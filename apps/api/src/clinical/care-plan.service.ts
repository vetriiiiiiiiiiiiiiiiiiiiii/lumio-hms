import { Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import type { FollowUpBookInput, FollowUpInput, ReferralInput, ReferralResponseInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { BookingEngine } from '../scheduling/booking.engine';
import { has, requireStaff, type ClinicalCtx } from './context';
import { clinicalEvent } from './events';

/** Follow-ups (booked through the same appointment engine) and referrals. */
@Injectable()
export class CarePlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: BookingEngine,
  ) {}

  private async treatingVisit(ctx: ClinicalCtx, visitId: string) {
    const staffId = requireStaff(ctx);
    if (!has(ctx, 'consultation.write')) throw Errors.forbidden('You cannot plan care');
    const visit = await this.prisma.visit.findFirst({ where: { id: visitId, hospitalId: ctx.scope.hospitalId } });
    if (!visit) throw Errors.notFound('Visit');
    if (visit.doctorStaffId !== staffId) throw Errors.forbidden('Only the treating doctor can do this', 'NOT_TREATING_DOCTOR');
    return { visit, staffId };
  }

  private followUpView(f: Prisma.FollowUpGetPayload<{ include: typeof FOLLOW_UP_INCLUDE }>) {
    return {
      id: f.id,
      visitId: f.visitId,
      status: f.status,
      recommendedDate: f.recommendedDate.toISOString().slice(0, 10),
      notes: f.notes,
      patient: f.patient,
      doctor: { staffId: f.doctor.id, fullName: f.doctor.user.fullName },
      appointment: f.appointment ? { id: f.appointment.id, appointmentNumber: f.appointment.appointmentNumber, startAt: f.appointment.startAt.toISOString(), status: f.appointment.status } : null,
      createdAt: f.createdAt.toISOString(),
    };
  }

  async createFollowUp(ctx: ClinicalCtx, visitId: string, input: FollowUpInput) {
    const { visit, staffId } = await this.treatingVisit(ctx, visitId);
    const today = new Date().toISOString().slice(0, 10);
    if (input.recommendedDate < today) throw Errors.badRequest('A follow-up date cannot be in the past', 'VALIDATION_FAILED');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const f = await tx.followUp.create({
          data: {
            hospitalId: ctx.scope.hospitalId,
            patientId: visit.patientId,
            visitId,
            doctorStaffId: staffId,
            recommendedDate: new Date(`${input.recommendedDate}T00:00:00Z`),
            notes: input.notes ?? null,
            createdById: staffId,
          },
          include: FOLLOW_UP_INCLUDE,
        });
        await clinicalEvent(this.audit, tx, ctx, 'follow_up.planned', 'FollowUp', f.id, { visitId, recommendedDate: input.recommendedDate });
        return this.followUpView(f);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('This visit already has an open follow-up', 'FOLLOW_UP_EXISTS');
      throw e;
    }
  }

  /** Reception or the doctor books the follow-up into a real slot with the same doctor. */
  async bookFollowUp(ctx: ClinicalCtx, id: string, input: FollowUpBookInput) {
    if (!has(ctx, 'appointment.create') && !has(ctx, 'consultation.write')) throw Errors.forbidden('You cannot book appointments');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM follow_ups WHERE id = ${id}::uuid FOR UPDATE`;
      const f = await tx.followUp.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!f) throw Errors.notFound('Follow-up');
      if (f.status !== 'PLANNED') throw Errors.conflict('This follow-up is already booked or closed', 'FOLLOW_UP_CLOSED');
      const appointment = await this.engine.bookInTx(tx, {
        hospitalId: ctx.scope.hospitalId,
        organizationId: ctx.scope.organizationId,
        doctorStaffId: f.doctorStaffId,
        patientId: f.patientId,
        startAt: new Date(input.startAt),
        source: 'STAFF',
        reason: 'Follow-up',
        actor: ctx.actor,
      });
      const updated = await tx.followUp.update({ where: { id }, data: { status: 'BOOKED', appointmentId: appointment.id }, include: FOLLOW_UP_INCLUDE });
      await clinicalEvent(this.audit, tx, ctx, 'follow_up.booked', 'FollowUp', id, { appointmentId: appointment.id });
      return this.followUpView(updated);
    });
  }

  async cancelFollowUp(ctx: ClinicalCtx, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const f = await tx.followUp.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!f) throw Errors.notFound('Follow-up');
      const staffId = requireStaff(ctx);
      if (f.doctorStaffId !== staffId && !has(ctx, 'appointment.cancel')) throw Errors.forbidden('Only the doctor or reception can cancel a follow-up');
      if (f.status !== 'PLANNED') throw Errors.conflict('Only a planned follow-up can be cancelled here. Cancel the booked appointment instead.', 'FOLLOW_UP_CLOSED');
      const updated = await tx.followUp.update({ where: { id }, data: { status: 'CANCELLED' }, include: FOLLOW_UP_INCLUDE });
      await clinicalEvent(this.audit, tx, ctx, 'follow_up.cancelled', 'FollowUp', id, {});
      return this.followUpView(updated);
    });
  }

  /** Reception's list of follow-ups to book. */
  async listFollowUps(ctx: ClinicalCtx, status: 'PLANNED' | 'BOOKED' | 'COMPLETED' | 'CANCELLED') {
    const rows = await this.prisma.followUp.findMany({
      where: { hospitalId: ctx.scope.hospitalId, status },
      orderBy: { recommendedDate: 'asc' },
      take: 200,
      include: FOLLOW_UP_INCLUDE,
    });
    return rows.map((f) => this.followUpView(f));
  }

  // ─────────── Referrals ───────────

  async createReferral(ctx: ClinicalCtx, visitId: string, input: ReferralInput) {
    const { visit, staffId } = await this.treatingVisit(ctx, visitId);
    if (input.toDepartmentId && !(await this.prisma.department.findFirst({ where: { id: input.toDepartmentId, hospitalId: ctx.scope.hospitalId } }))) {
      throw Errors.badRequest('That department is not in this hospital', 'DEPARTMENT_NOT_IN_HOSPITAL');
    }
    if (input.toDoctorStaffId) {
      if (input.toDoctorStaffId === staffId) throw Errors.badRequest('You cannot refer a patient to yourself', 'SELF_REFERRAL');
      const doctor = await this.prisma.staff.findFirst({ where: { id: input.toDoctorStaffId, hospitalId: ctx.scope.hospitalId, doctorProfile: { isNot: null } } });
      if (!doctor) throw Errors.badRequest('That doctor is not in this hospital', 'DOCTOR_NOT_IN_HOSPITAL');
    }
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.referral.create({
        data: {
          hospitalId: ctx.scope.hospitalId,
          patientId: visit.patientId,
          visitId,
          fromDoctorStaffId: staffId,
          toDepartmentId: input.toDepartmentId ?? null,
          toDoctorStaffId: input.toDoctorStaffId ?? null,
          externalFacility: input.externalFacility ?? null,
          reason: input.reason,
          urgency: input.urgency,
        },
      });
      await clinicalEvent(this.audit, tx, ctx, 'referral.created', 'Referral', r.id, { visitId, urgency: r.urgency, external: Boolean(r.externalFacility) }, {
        eventType: 'referral.created',
        payload: { referralId: r.id, toDoctorStaffId: r.toDoctorStaffId, toDepartmentId: r.toDepartmentId },
      });
      return { id: r.id, status: r.status, urgency: r.urgency };
    });
  }

  /** The receiving doctor (or a doctor of the receiving department) responds; the referrer can cancel. */
  async respondReferral(ctx: ClinicalCtx, id: string, input: ReferralResponseInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.referral.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!r) throw Errors.notFound('Referral');
      const isReferrer = r.fromDoctorStaffId === staffId;
      const inDept = r.toDepartmentId ? Boolean(await tx.staffDepartment.findFirst({ where: { staffId, departmentId: r.toDepartmentId } })) : false;
      const isReceiver = r.toDoctorStaffId ? r.toDoctorStaffId === staffId : inDept;
      if (input.status === 'CANCELLED' ? !isReferrer : !isReceiver || !has(ctx, 'consultation.write')) {
        throw Errors.forbidden(input.status === 'CANCELLED' ? 'Only the referring doctor can cancel a referral' : 'Only the receiving doctor can respond to this referral');
      }
      const allowed: Record<string, string[]> = { OPEN: ['ACCEPTED', 'DECLINED', 'CANCELLED', 'COMPLETED'], ACCEPTED: ['COMPLETED', 'CANCELLED'] };
      if (!(allowed[r.status] ?? []).includes(input.status)) throw Errors.conflict(`A ${r.status.toLowerCase()} referral cannot be marked ${input.status.toLowerCase()}`, 'INVALID_STATUS_TRANSITION');
      const updated = await tx.referral.update({ where: { id }, data: { status: input.status, responseNote: input.note ?? null, respondedAt: new Date(), ...(r.toDoctorStaffId || input.status === 'CANCELLED' ? {} : { toDoctorStaffId: staffId }) } });
      await clinicalEvent(this.audit, tx, ctx, 'referral.updated', 'Referral', id, { status: updated.status });
      return { id: updated.id, status: updated.status };
    });
  }
}

const FOLLOW_UP_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true } },
  doctor: { select: { id: true, user: { select: { fullName: true } } } },
  appointment: { select: { id: true, appointmentNumber: true, startAt: true, status: true } },
} satisfies Prisma.FollowUpInclude;
