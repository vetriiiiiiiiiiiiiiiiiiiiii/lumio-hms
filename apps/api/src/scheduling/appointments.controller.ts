import { journeysFor, visitsWithVitals } from '../clinical/journey';
import { Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@lumio/db';
import {
  appointmentListSchema,
  cancelSchema,
  rescheduleSchema,
  slotQuerySchema,
  staffBookingSchema,
  statusChangeSchema,
  type AppointmentListInput,
  type CancelInput,
  type RescheduleInput,
  type StaffBookingInput,
  type StatusChangeInput,
} from '@lumio/validation';
import { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { BookingEngine, type Actor } from './booking.engine';
import { addDays, dateOnly, localDate, zonedToUtc } from './time';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

export const APPOINTMENT_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
  doctor: { select: { id: true, user: { select: { fullName: true } }, doctorProfile: { select: { specialization: true } } } },
  department: { select: { id: true, name: true } },
  visit: { select: { id: true, visitNumber: true, tokenNumber: true, status: true } },
} satisfies Prisma.AppointmentInclude;

type AppointmentRow = Prisma.AppointmentGetPayload<{ include: typeof APPOINTMENT_INCLUDE }>;

export function toAppointmentView(a: AppointmentRow) {
  return {
    id: a.id,
    appointmentNumber: a.appointmentNumber,
    hospitalId: a.hospitalId,
    status: a.status,
    source: a.source,
    startAt: a.startAt.toISOString(),
    endAt: a.endAt.toISOString(),
    reason: a.reason,
    checkedInAt: a.checkedInAt?.toISOString() ?? null,
    cancelReason: a.cancelReason,
    rescheduledFromId: a.rescheduledFromId,
    patient: { ...a.patient, dateOfBirth: a.patient.dateOfBirth.toISOString().slice(0, 10) },
    doctor: { staffId: a.doctor.id, fullName: a.doctor.user.fullName, specialization: a.doctor.doctorProfile?.specialization ?? null },
    department: a.department,
    visit: a.visit,
  };
}

function actorOf(auth: AuthContext, scope: HospitalScope, req: AppRequest): Actor {
  return { type: 'USER', userId: auth.userId, client: clientInfo(req), accessVia: scope.via };
}

@ApiTags('appointments')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class AppointmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: BookingEngine,
  ) {}

  @Get('appointments')
  @HospitalAccess('appointment.read')
  @ApiOperation({ summary: 'Reception dashboard list: tabs and filters, live from the database' })
  @ApiZodQuery(appointmentListSchema)
  async list(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(appointmentListSchema) q: AppointmentListInput) {
    const tz = await this.timezone(scope.hospitalId);
    const where = this.listWhere(scope.hospitalId, tz, q);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.appointment.findMany({
        where,
        include: APPOINTMENT_INCLUDE,
        orderBy: q.tab === 'waiting' || q.tab === 'checked_in' ? [{ checkedInAt: 'asc' }] : [{ startAt: q.tab === 'all' || q.tab === 'cancelled' ? 'desc' : 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.appointment.count({ where }),
    ]);
    return { items: items.map(toAppointmentView), page: q.page, pageSize: q.pageSize, total };
  }

  @Get('appointments/stats')
  @HospitalAccess('appointment.read')
  @ApiOperation({ summary: 'Counts by status and source for one local day' })
  @ApiZodQuery(slotQuerySchema.partial())
  async stats(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(slotQuerySchema.partial()) q: { date?: string }) {
    const tz = await this.timezone(scope.hospitalId);
    const date = q.date ?? localDate(new Date(), tz);
    const where = { hospitalId: scope.hospitalId, startAt: { gte: zonedToUtc(date, 0, tz), lt: zonedToUtc(addDays(date, 1), 0, tz) } };
    const [byStatus, bySource] = await Promise.all([
      this.prisma.appointment.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.appointment.groupBy({ by: ['source'], where, _count: { _all: true } }),
    ]);
    const status = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]));
    const total = byStatus.filter((r) => r.status !== 'RESCHEDULED').reduce((n, r) => n + r._count._all, 0);
    return { date, timeZone: tz, total, byStatus: status, bySource: Object.fromEntries(bySource.map((r) => [r.source, r._count._all])) };
  }

  @Get('appointments/:id')
  @HospitalAccess('appointment.read')
  async get(@Param('hospitalId') _h: string, @Param('id', uuidPipe) id: string, @CurrentHospital() scope: HospitalScope) {
    const a = await this.prisma.appointment.findFirst({ where: { id, hospitalId: scope.hospitalId }, include: { ...APPOINTMENT_INCLUDE, statusHistory: { orderBy: { changedAt: 'asc' } } } });
    if (!a) throw Errors.notFound('Appointment');
    return { ...toAppointmentView(a), history: a.statusHistory.map((h) => ({ from: h.fromStatus, to: h.toStatus, reason: h.reason, actorType: h.actorType, at: h.changedAt.toISOString() })) };
  }

  @Post('appointments')
  @HospitalAccess('appointment.create')
  @ApiOperation({ summary: 'Book for a patient (phone, desk or walk-in). Walk-in without startAt joins today\'s queue.' })
  @ApiZodBody(staffBookingSchema)
  async create(
    @Param('hospitalId') _h: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(staffBookingSchema) body: StaffBookingInput,
    @ReqCtx() req: AppRequest,
  ) {
    if (body.checkInNow && !scope.permissions.has('appointment.checkin')) throw Errors.forbidden('You cannot check patients in');
    const a = await this.engine.book({
      hospitalId: scope.hospitalId,
      organizationId: scope.organizationId,
      doctorStaffId: body.doctorStaffId,
      patientId: body.patientId,
      startAt: body.startAt ? new Date(body.startAt) : undefined,
      departmentId: body.departmentId,
      source: body.source,
      reason: body.reason,
      checkInNow: body.checkInNow,
      actor: actorOf(auth, scope, req),
    });
    return this.view(a.id);
  }

  @Post('appointments/:id/cancel')
  @HospitalAccess('appointment.cancel')
  @ApiZodBody(cancelSchema)
  async cancel(@Param('hospitalId') _h: string, @Param('id', uuidPipe) id: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(cancelSchema) body: CancelInput, @ReqCtx() req: AppRequest) {
    const a = await this.engine.cancel(id, scope.hospitalId, scope.organizationId, body.reason, actorOf(auth, scope, req));
    return this.view(a.id);
  }

  @Post('appointments/:id/reschedule')
  @HospitalAccess('appointment.update')
  @ApiOperation({ summary: 'Move to another slot of the same doctor. Returns the new appointment.' })
  @ApiZodBody(rescheduleSchema)
  async reschedule(@Param('hospitalId') _h: string, @Param('id', uuidPipe) id: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(rescheduleSchema) body: RescheduleInput, @ReqCtx() req: AppRequest) {
    const a = await this.engine.reschedule(id, scope.hospitalId, scope.organizationId, new Date(body.startAt), actorOf(auth, scope, req), { reason: body.reason });
    return this.view(a.id);
  }

  @Post('appointments/:id/check-in')
  @HospitalAccess('appointment.checkin')
  @ApiOperation({ summary: 'Check in: creates the visit (LUM-V-…) and the queue token' })
  async checkIn(@Param('hospitalId') _h: string, @Param('id', uuidPipe) id: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    const r = await this.engine.checkIn(id, scope.hospitalId, scope.organizationId, actorOf(auth, scope, req));
    return this.view(r.appointment.id);
  }

  @Post('appointments/:id/status')
  @HospitalAccess('queue.read')
  @ApiOperation({ summary: 'Consultation started / completed (doctor or queue staff), or no-show (reception)' })
  @ApiZodBody(statusChangeSchema)
  async status(@Param('hospitalId') _h: string, @Param('id', uuidPipe) id: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(statusChangeSchema) body: StatusChangeInput, @ReqCtx() req: AppRequest) {
    const a = await this.prisma.appointment.findFirst({ where: { id, hospitalId: scope.hospitalId }, select: { doctor: { select: { userId: true } } } });
    if (!a) throw Errors.notFound('Appointment');
    const isTreatingDoctor = a.doctor.userId === auth.userId;
    if (body.status === 'NO_SHOW') {
      if (!scope.permissions.has('appointment.checkin')) throw Errors.forbidden('Only reception can mark a no-show');
    } else if (!isTreatingDoctor && !scope.permissions.has('queue.manage')) {
      throw Errors.forbidden('Only the treating doctor or queue staff can change the consultation status');
    }
    const updated = await this.engine.changeStatus(id, scope.hospitalId, scope.organizationId, body.status, actorOf(auth, scope, req), body.reason);
    return this.view(updated.id);
  }

  @Get('queue')
  @HospitalAccess('queue.read')
  @ApiOperation({ summary: "Today's OPD queue, by doctor and token" })
  @ApiZodQuery(z.object({ doctorStaffId: z.uuid().optional(), date: z.iso.date().optional() }))
  async queue(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(z.object({ doctorStaffId: z.uuid().optional(), date: z.iso.date().optional() })) q: { doctorStaffId?: string; date?: string }) {
    const tz = await this.timezone(scope.hospitalId);
    const date = q.date ?? localDate(new Date(), tz);
    const visits = await this.prisma.visit.findMany({
      where: { hospitalId: scope.hospitalId, type: 'OPD', queueDate: dateOnly(date), ...(q.doctorStaffId ? { doctorStaffId: q.doctorStaffId } : {}) },
      include: {
        patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        doctor: { select: { id: true, user: { select: { fullName: true } } } },
        department: { select: { id: true, name: true } },
        appointment: { select: { id: true, appointmentNumber: true, status: true, startAt: true, source: true } },
      },
      orderBy: [{ doctorStaffId: 'asc' }, { tokenNumber: 'asc' }],
    });
    const ids = visits.map((v) => v.id);
    const [journeys, vitals] = await Promise.all([journeysFor(this.prisma, ids), visitsWithVitals(this.prisma, ids)]);
    let position = 0;
    let lastDoctor = '';
    return {
      date,
      items: visits.map((v) => {
        if (v.doctorStaffId !== lastDoctor) {
          lastDoctor = v.doctorStaffId;
          position = 0;
        }
        const waiting = v.status === 'OPEN' && v.appointment?.status === 'CHECKED_IN';
        if (waiting) position += 1;
        return {
          visitId: v.id,
          visitNumber: v.visitNumber,
          tokenNumber: v.tokenNumber,
          queuePosition: waiting ? position : null,
          visitStatus: v.status,
          checkedInAt: v.checkedInAt.toISOString(),
          patient: { ...v.patient, dateOfBirth: v.patient.dateOfBirth.toISOString().slice(0, 10) },
          doctor: { staffId: v.doctor.id, fullName: v.doctor.user.fullName },
          department: v.department,
          journey: journeys.get(v.id) ?? null,
          vitalsRecorded: vitals.has(v.id),
          appointment: v.appointment ? { ...v.appointment, startAt: v.appointment.startAt.toISOString() } : null,
        };
      }),
    };
  }

  private async view(id: string) {
    return toAppointmentView(await this.prisma.appointment.findUniqueOrThrow({ where: { id }, include: APPOINTMENT_INCLUDE }));
  }

  private async timezone(hospitalId: string) {
    return (await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } })).timezone;
  }

  private listWhere(hospitalId: string, tz: string, q: AppointmentListInput): Prisma.AppointmentWhereInput {
    const today = localDate(new Date(), tz);
    const date = q.date ?? today;
    const dayRange = { gte: zonedToUtc(date, 0, tz), lt: zonedToUtc(addDays(date, 1), 0, tz) };
    const base: Prisma.AppointmentWhereInput = {
      hospitalId,
      ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      ...(q.doctorStaffId ? { doctorStaffId: q.doctorStaffId } : {}),
      ...(q.source ? { source: q.source } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
    };
    const status = q.status ? { status: q.status } : {};
    switch (q.tab) {
      case 'today':
        return { ...base, startAt: dayRange, status: q.status ?? { not: 'RESCHEDULED' } };
      case 'upcoming':
        return { ...base, startAt: { gte: q.date ? dayRange.gte : new Date() }, status: q.status ?? { in: ['PENDING', 'CONFIRMED'] } };
      case 'checked_in':
        return { ...base, startAt: dayRange, status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] } };
      case 'waiting':
        return { ...base, startAt: dayRange, status: 'CHECKED_IN' };
      case 'completed':
        return { ...base, startAt: dayRange, status: 'COMPLETED' };
      case 'cancelled':
        return { ...base, ...(q.date ? { startAt: dayRange } : {}), status: { in: ['CANCELLED', 'NO_SHOW'] } };
      case 'all':
      default:
        return { ...base, ...(q.date ? { startAt: dayRange } : {}), ...status };
    }
  }
}
