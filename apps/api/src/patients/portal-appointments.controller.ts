import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { cancelSchema, portalConfirmSchema, portalHoldSchema, type CancelInput, type PortalConfirmInput, type PortalHoldInput } from '@lumio/validation';
import { CurrentAuth, ReqCtx, SelfAccess } from '../common/auth/decorators';
import { AppException, Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { APPOINTMENT_INCLUDE, toAppointmentView } from '../scheduling/appointments.controller';
import { BookingEngine, HOLD_MINUTES, type Actor } from '../scheduling/booking.engine';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Patient portal booking: hold a slot for a few minutes, then confirm. Same engine as every other channel. */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalAppointmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: BookingEngine,
  ) {}

  private async patient(auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), include: { patient: { select: { id: true, status: true } } } });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patient;
  }

  private actor(auth: AuthContext, req: AppRequest): Actor {
    return { type: 'PATIENT', userId: auth.userId, client: clientInfo(req) };
  }

  private async hospitalOrg(hospitalId: string) {
    const h = await this.prisma.hospital.findUnique({ where: { id: hospitalId }, select: { organizationId: true, status: true } });
    if (!h || h.status !== 'ACTIVE') throw Errors.notFound('Hospital');
    return h.organizationId;
  }

  @Get('appointments')
  @SelfAccess('self.appointments.manage')
  @ApiOperation({ summary: 'My appointments at every hospital (upcoming first, then history)' })
  async list(@CurrentAuth() auth: AuthContext) {
    const p = await this.patient(auth);
    const rows = await this.prisma.appointment.findMany({
      where: { patientId: p.id, status: { not: 'RESCHEDULED' } },
      include: { ...APPOINTMENT_INCLUDE, hospital: { select: { id: true, name: true, timezone: true } } },
      orderBy: { startAt: 'desc' },
      take: 100,
    });
    const now = Date.now();
    const views = rows.map((r) => ({ ...toAppointmentView(r), hospital: r.hospital }));
    return {
      upcoming: views.filter((v) => new Date(v.startAt).getTime() >= now && ['CONFIRMED', 'PENDING', 'CHECKED_IN', 'IN_CONSULTATION'].includes(v.status)).reverse(),
      past: views.filter((v) => !(new Date(v.startAt).getTime() >= now && ['CONFIRMED', 'PENDING', 'CHECKED_IN', 'IN_CONSULTATION'].includes(v.status))),
    };
  }

  @Post('appointment-holds')
  @SelfAccess('self.appointments.manage')
  @ApiOperation({ summary: `Hold a slot for ${HOLD_MINUTES} minutes while the patient confirms` })
  @ApiZodBody(portalHoldSchema)
  async hold(@CurrentAuth() auth: AuthContext, @ZodBody(portalHoldSchema) body: PortalHoldInput, @ReqCtx() req: AppRequest) {
    const p = await this.patient(auth);
    await this.hospitalOrg(body.hospitalId);
    if (body.rescheduleOf) {
      const own = await this.prisma.appointment.findFirst({ where: { id: body.rescheduleOf, patientId: p.id }, select: { id: true } });
      if (!own) throw Errors.notFound('Appointment');
    }
    const h = await this.engine.hold({ hospitalId: body.hospitalId, doctorStaffId: body.doctorStaffId, patientId: p.id, startAt: new Date(body.startAt), actor: this.actor(auth, req), rescheduleOf: body.rescheduleOf });
    return { holdId: h.id, expiresAt: h.expiresAt.toISOString() };
  }

  @Delete('appointment-holds/:holdId')
  @SelfAccess('self.appointments.manage')
  @HttpCode(204)
  async releaseHold(@CurrentAuth() auth: AuthContext, @Param('holdId', uuidPipe) holdId: string) {
    const p = await this.patient(auth);
    await this.engine.releaseHold(holdId, p.id);
  }

  @Post('appointments')
  @SelfAccess('self.appointments.manage')
  @ApiOperation({ summary: 'Confirm a held slot. Returns the booking reference (LUM-A-…).' })
  @ApiZodBody(portalConfirmSchema)
  async confirm(@CurrentAuth() auth: AuthContext, @ZodBody(portalConfirmSchema) body: PortalConfirmInput, @ReqCtx() req: AppRequest) {
    // A new booking says what it is for, so the doctor and reception know before the visit.
    if (!body.reason || body.reason.length < 3) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Say what the appointment is for', [{ path: 'reason', message: 'Say what the appointment is for (for example: fever for 3 days)' }]);
    }
    const p = await this.patient(auth);
    const hold = await this.prisma.appointmentSlotHold.findFirst({ where: { id: body.holdId, patientId: p.id }, include: { slot: true } });
    if (!hold) throw Errors.notFound('Hold');
    const organizationId = await this.hospitalOrg(hold.slot.hospitalId);
    const a = await this.engine.book({
      hospitalId: hold.slot.hospitalId,
      organizationId,
      doctorStaffId: hold.slot.doctorStaffId,
      patientId: p.id,
      startAt: hold.slot.startAt,
      source: 'WEB',
      reason: body.reason,
      holdId: hold.id,
      actor: this.actor(auth, req),
    });
    return toAppointmentView(await this.prisma.appointment.findUniqueOrThrow({ where: { id: a.id }, include: APPOINTMENT_INCLUDE }));
  }

  @Post('appointments/:id/cancel')
  @SelfAccess('self.appointments.manage')
  @ApiZodBody(cancelSchema)
  async cancel(@CurrentAuth() auth: AuthContext, @Param('id', uuidPipe) id: string, @ZodBody(cancelSchema) body: CancelInput, @ReqCtx() req: AppRequest) {
    const p = await this.patient(auth);
    const a = await this.prisma.appointment.findFirst({ where: { id, patientId: p.id } });
    if (!a) throw Errors.notFound('Appointment');
    const organizationId = await this.hospitalOrg(a.hospitalId);
    const updated = await this.engine.cancel(id, a.hospitalId, organizationId, body.reason, this.actor(auth, req), { patientId: p.id });
    return toAppointmentView(await this.prisma.appointment.findUniqueOrThrow({ where: { id: updated.id }, include: APPOINTMENT_INCLUDE }));
  }

  @Post('appointments/:id/reschedule')
  @SelfAccess('self.appointments.manage')
  @ApiOperation({ summary: 'Move to a newly held slot of the same doctor' })
  @ApiZodBody(portalConfirmSchema)
  async reschedule(@CurrentAuth() auth: AuthContext, @Param('id', uuidPipe) id: string, @ZodBody(portalConfirmSchema) body: PortalConfirmInput, @ReqCtx() req: AppRequest) {
    const p = await this.patient(auth);
    const a = await this.prisma.appointment.findFirst({ where: { id, patientId: p.id } });
    if (!a) throw Errors.notFound('Appointment');
    const hold = await this.prisma.appointmentSlotHold.findFirst({ where: { id: body.holdId, patientId: p.id }, include: { slot: true } });
    if (!hold) throw Errors.notFound('Hold');
    if (hold.slot.doctorStaffId !== a.doctorStaffId) throw Errors.badRequest('Choose a time with the same doctor', 'DIFFERENT_DOCTOR');
    if (a.startAt.getTime() <= Date.now()) throw Errors.conflict('Past appointments cannot be changed online', 'TOO_LATE_TO_CHANGE');
    const organizationId = await this.hospitalOrg(a.hospitalId);
    const created = await this.engine.reschedule(id, a.hospitalId, organizationId, hold.slot.startAt, this.actor(auth, req), { patientId: p.id, holdId: hold.id });
    return toAppointmentView(await this.prisma.appointment.findUniqueOrThrow({ where: { id: created.id }, include: APPOINTMENT_INCLUDE }));
  }
}
