import { Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  availabilityExceptionSchema,
  doctorProfileSchema,
  doctorScheduleSchema,
  slotQuerySchema,
  type AvailabilityExceptionInput,
  type DoctorProfileInput,
  type DoctorScheduleInput,
} from '@lumio/validation';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { BookingEngine } from './booking.engine';
import { dateOnly, dateOnlyString, minuteToClock, zonedToUtc } from './time';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('doctors')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/doctors')
export class DoctorsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: BookingEngine,
  ) {}

  @Get()
  @HospitalAccess('appointment.read')
  @ApiOperation({ summary: 'Doctors of this hospital with departments' })
  async list(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope) {
    const rows = await this.prisma.staff.findMany({
      where: { hospitalId: scope.hospitalId, status: 'ACTIVE', doctorProfile: { isNot: null } },
      include: {
        user: { select: { fullName: true } },
        doctorProfile: true,
        departments: { include: { department: { select: { id: true, name: true, code: true } } } },
      },
      orderBy: { user: { fullName: 'asc' } },
    });
    return rows.map((s) => ({
      staffId: s.id,
      userId: s.userId,
      fullName: s.user.fullName,
      designation: s.designation,
      specialization: s.doctorProfile!.specialization,
      qualifications: s.doctorProfile!.qualifications,
      registrationNumber: s.doctorProfile!.registrationNumber,
      consultationFee: s.doctorProfile!.consultationFee?.toString() ?? null,
      isAcceptingAppointments: s.doctorProfile!.isAcceptingAppointments,
      departments: s.departments.map((d) => d.department),
    }));
  }

  @Put(':staffId/profile')
  @HospitalAccess('staff.manage')
  @ApiOperation({ summary: 'Create or update the doctor profile of a staff member' })
  @ApiZodBody(doctorProfileSchema)
  async upsertProfile(
    @Param('hospitalId') _h: string,
    @Param('staffId', uuidPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(doctorProfileSchema) body: DoctorProfileInput,
    @ReqCtx() req: AppRequest,
  ) {
    const staff = await this.prisma.staff.findFirst({ where: { id: staffId, hospitalId: scope.hospitalId } });
    if (!staff) throw Errors.notFound('Staff member');
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.doctorProfile.upsert({ where: { staffId }, create: { staffId, ...body }, update: body });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'doctor.profile_saved', entityType: 'DoctorProfile', entityId: profile.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req), metadata: { staffId, fields: Object.keys(body) } },
        tx,
      );
      return { ...profile, consultationFee: profile.consultationFee?.toString() ?? null };
    });
  }

  // ─────────── Weekly schedules ───────────

  @Get(':staffId/schedules')
  @HospitalAccess('appointment.read')
  async schedules(@Param('hospitalId') _h: string, @Param('staffId', uuidPipe) staffId: string, @CurrentHospital() scope: HospitalScope) {
    await this.engine.loadDoctor(this.prisma, scope.hospitalId, staffId);
    const rows = await this.prisma.doctorSchedule.findMany({
      where: { hospitalId: scope.hospitalId, doctorStaffId: staffId, isActive: true },
      include: { department: { select: { id: true, name: true } } },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      dayOfWeek: r.dayOfWeek,
      startTime: minuteToClock(r.startMinute),
      endTime: minuteToClock(r.endMinute),
      slotMinutes: r.slotMinutes,
      capacity: r.capacity,
      validFrom: dateOnlyString(r.validFrom),
      validTo: r.validTo ? dateOnlyString(r.validTo) : null,
      department: r.department,
    }));
  }

  @Post(':staffId/schedules')
  @HospitalAccess('schedule.manage')
  @ApiOperation({ summary: 'Add a weekly OPD session (one row per chosen weekday)' })
  @ApiZodBody(doctorScheduleSchema)
  async addSchedule(
    @Param('hospitalId') _h: string,
    @Param('staffId', uuidPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(doctorScheduleSchema) body: DoctorScheduleInput,
    @ReqCtx() req: AppRequest,
  ) {
    const doctor = await this.engine.loadDoctor(this.prisma, scope.hospitalId, staffId);
    await this.assertDoctorInDepartment(doctor.id, scope.hospitalId, body.departmentId);
    const existing = await this.prisma.doctorSchedule.findMany({ where: { hospitalId: scope.hospitalId, doctorStaffId: staffId, isActive: true, dayOfWeek: { in: body.daysOfWeek } } });
    const newFrom = body.validFrom;
    const newTo = body.validTo ?? '9999-12-31';
    const clash = existing.find((e) => {
      const from = dateOnlyString(e.validFrom);
      const to = e.validTo ? dateOnlyString(e.validTo) : '9999-12-31';
      return from <= newTo && newFrom <= to && e.startMinute < body.endTime && body.startTime < e.endMinute;
    });
    if (clash) throw Errors.conflict(`This overlaps an existing session (${minuteToClock(clash.startMinute)}–${minuteToClock(clash.endMinute)}) on the same day`, 'SCHEDULE_OVERLAP');
    return this.prisma.$transaction(async (tx) => {
      const created = [];
      for (const day of body.daysOfWeek) {
        created.push(
          await tx.doctorSchedule.create({
            data: {
              hospitalId: scope.hospitalId,
              doctorStaffId: staffId,
              departmentId: body.departmentId,
              dayOfWeek: day,
              startMinute: body.startTime,
              endMinute: body.endTime,
              slotMinutes: body.slotMinutes,
              capacity: body.capacity,
              validFrom: dateOnly(body.validFrom),
              validTo: body.validTo ? dateOnly(body.validTo) : null,
              createdById: auth.userId,
            },
          }),
        );
      }
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'doctor.schedule_added', entityType: 'DoctorSchedule', entityId: created[0]!.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req), metadata: { staffId, days: body.daysOfWeek } },
        tx,
      );
      return { created: created.length, ids: created.map((c) => c.id) };
    });
  }

  @Delete(':staffId/schedules/:scheduleId')
  @HospitalAccess('schedule.manage')
  @ApiOperation({ summary: 'Stop a weekly session. Existing bookings are kept and reported back.' })
  async removeSchedule(
    @Param('hospitalId') _h: string,
    @Param('staffId', uuidPipe) staffId: string,
    @Param('scheduleId', uuidPipe) scheduleId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    const s = await this.prisma.doctorSchedule.findFirst({ where: { id: scheduleId, hospitalId: scope.hospitalId, doctorStaffId: staffId, isActive: true } });
    if (!s) throw Errors.notFound('Schedule');
    return this.prisma.$transaction(async (tx) => {
      await tx.doctorSchedule.update({ where: { id: s.id }, data: { isActive: false } });
      await tx.transactionalOutbox.create({ data: { eventType: 'doctor.schedule_changed', aggregateType: 'Staff', aggregateId: staffId, hospitalId: scope.hospitalId, payload: { scheduleId: s.id, change: 'removed' } } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'doctor.schedule_removed', entityType: 'DoctorSchedule', entityId: s.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req) },
        tx,
      );
      return { removed: true, affectedAppointments: await this.futureBookingsCount(staffId, scope.hospitalId) };
    });
  }

  // ─────────── Leave and extra hours ───────────

  @Get(':staffId/exceptions')
  @HospitalAccess('appointment.read')
  async exceptions(@Param('hospitalId') _h: string, @Param('staffId', uuidPipe) staffId: string, @CurrentHospital() scope: HospitalScope) {
    const rows = await this.prisma.doctorAvailabilityException.findMany({
      where: { hospitalId: scope.hospitalId, doctorStaffId: staffId, date: { gte: dateOnly(new Date().toISOString().slice(0, 10)) } },
      orderBy: [{ date: 'asc' }, { startMinute: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      date: dateOnlyString(r.date),
      startTime: r.startMinute === null ? null : minuteToClock(r.startMinute),
      endTime: r.endMinute === null ? null : minuteToClock(r.endMinute),
      departmentId: r.departmentId,
      slotMinutes: r.slotMinutes,
      capacity: r.capacity,
      reason: r.reason,
    }));
  }

  @Post(':staffId/exceptions')
  @HospitalAccess('schedule.manage')
  @ApiOperation({ summary: 'Add leave (UNAVAILABLE) or extra hours. Leave lists the bookings that need rescheduling.' })
  @ApiZodBody(availabilityExceptionSchema)
  async addException(
    @Param('hospitalId') _h: string,
    @Param('staffId', uuidPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(availabilityExceptionSchema) body: AvailabilityExceptionInput,
    @ReqCtx() req: AppRequest,
  ) {
    const doctor = await this.engine.loadDoctor(this.prisma, scope.hospitalId, staffId);
    if (body.type === 'EXTRA_HOURS') await this.assertDoctorInDepartment(doctor.id, scope.hospitalId, body.departmentId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.doctorAvailabilityException.create({
        data: {
          hospitalId: scope.hospitalId,
          doctorStaffId: staffId,
          date: dateOnly(body.date),
          type: body.type,
          startMinute: body.startTime ?? null,
          endMinute: body.endTime ?? null,
          departmentId: body.type === 'EXTRA_HOURS' ? body.departmentId : null,
          slotMinutes: body.type === 'EXTRA_HOURS' ? body.slotMinutes : null,
          capacity: body.type === 'EXTRA_HOURS' ? body.capacity : null,
          reason: body.reason ?? null,
          createdById: auth.userId,
        },
      });
      let affected: Array<{ id: string; appointmentNumber: string; startAt: Date }> = [];
      if (body.type === 'UNAVAILABLE') {
        const tz = doctor.hospital.timezone;
        const from = zonedToUtc(body.date, body.startTime ?? 0, tz);
        const to = zonedToUtc(body.date, body.endTime ?? 1440, tz);
        affected = await tx.appointment.findMany({
          where: { doctorStaffId: staffId, hospitalId: scope.hospitalId, status: { in: ['PENDING', 'CONFIRMED'] }, startAt: { lt: to }, endAt: { gt: from } },
          select: { id: true, appointmentNumber: true, startAt: true },
          orderBy: { startAt: 'asc' },
        });
      }
      await tx.transactionalOutbox.create({ data: { eventType: 'doctor.schedule_changed', aggregateType: 'Staff', aggregateId: staffId, hospitalId: scope.hospitalId, payload: { exceptionId: row.id, type: body.type, date: body.date, affectedAppointmentIds: affected.map((a) => a.id) } } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'doctor.availability_exception_added', entityType: 'DoctorAvailabilityException', entityId: row.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req), metadata: { staffId, type: body.type, date: body.date, affected: affected.length } },
        tx,
      );
      return { id: row.id, affectedAppointments: affected };
    });
  }

  @Delete(':staffId/exceptions/:exceptionId')
  @HospitalAccess('schedule.manage')
  async removeException(
    @Param('hospitalId') _h: string,
    @Param('staffId', uuidPipe) staffId: string,
    @Param('exceptionId', uuidPipe) exceptionId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    const row = await this.prisma.doctorAvailabilityException.findFirst({ where: { id: exceptionId, hospitalId: scope.hospitalId, doctorStaffId: staffId } });
    if (!row) throw Errors.notFound('Availability exception');
    if (row.type === 'EXTRA_HOURS') {
      const tz = (await this.prisma.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId } })).timezone;
      const d = dateOnlyString(row.date);
      const booked = await this.prisma.appointment.count({
        where: { doctorStaffId: staffId, status: { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'] }, startAt: { gte: zonedToUtc(d, row.startMinute!, tz), lt: zonedToUtc(d, row.endMinute!, tz) } },
      });
      if (booked > 0) throw Errors.conflict(`${booked} appointment(s) are booked in these extra hours. Reschedule or cancel them first.`, 'HAS_BOOKINGS');
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.doctorAvailabilityException.delete({ where: { id: row.id } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'doctor.availability_exception_removed', entityType: 'DoctorAvailabilityException', entityId: row.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req), metadata: { staffId, type: row.type } },
        tx,
      );
      return { removed: true };
    });
  }

  @Get(':staffId/slots')
  @HospitalAccess('appointment.read')
  @ApiZodQuery(slotQuerySchema)
  slots(@Param('hospitalId') _h: string, @Param('staffId', uuidPipe) staffId: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(slotQuerySchema) q: z.output<typeof slotQuerySchema>) {
    return this.engine.availability(scope.hospitalId, staffId, q.date);
  }

  private async assertDoctorInDepartment(staffId: string, hospitalId: string, departmentId: string) {
    const ok = await this.prisma.staffDepartment.findFirst({ where: { staffId, departmentId, department: { hospitalId, isActive: true } } });
    if (!ok) throw Errors.badRequest('The doctor does not work in that department', 'DOCTOR_NOT_IN_DEPARTMENT');
  }

  private futureBookingsCount(staffId: string, hospitalId: string) {
    return this.prisma.appointment.count({ where: { doctorStaffId: staffId, hospitalId, status: { in: ['PENDING', 'CONFIRMED'] }, startAt: { gt: new Date() } } });
  }
}
