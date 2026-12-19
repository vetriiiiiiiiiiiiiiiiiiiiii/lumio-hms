import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { has, type ClinicalCtx, type Db } from './context';

export type AccessMode = 'care' | 'break_glass';

/**
 * Clinical read access needs patient.clinical.read AND a care relationship with the patient in this
 * hospital, or an explicit break-glass reason (audited). Writes go through the same check.
 */
@Injectable()
export class CareAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async hasCareRelationship(staffId: string | null, hospitalId: string, patientId: string, db: Db = this.prisma): Promise<boolean> {
    if (!staffId) return false;
    const since = new Date(Date.now() - 365 * 86_400_000);
    const [visit, appt, referral, nursing] = await Promise.all([
      db.visit.findFirst({ where: { hospitalId, patientId, doctorStaffId: staffId }, select: { id: true } }),
      db.appointment.findFirst({
        where: { hospitalId, patientId, doctorStaffId: staffId, startAt: { gte: since }, status: { notIn: ['CANCELLED', 'RESCHEDULED'] } },
        select: { id: true },
      }),
      db.referral.findFirst({
        where: {
          hospitalId,
          patientId,
          status: { in: ['OPEN', 'ACCEPTED'] },
          OR: [{ toDoctorStaffId: staffId }, { toDepartment: { staff: { some: { staffId } } } }],
        },
        select: { id: true },
      }),
      // A nurse currently assigned to the patient's admission here.
      db.nursingAssignment.findFirst({ where: { hospitalId, nurseStaffId: staffId, endAt: null, admission: { patientId, status: { in: ['ADMITTED', 'DISCHARGE_APPROVED'] } } }, select: { id: true } }),
    ]);
    return Boolean(visit || appt || referral || nursing);
  }

  /** Throws unless the caller may read this patient's clinical record here. Audits every read. */
  async assertRead(ctx: ClinicalCtx, patientId: string, what: string, breakGlassReason?: string): Promise<AccessMode> {
    if (!has(ctx, 'patient.clinical.read')) throw Errors.forbidden('You do not have access to clinical records');
    const patient = await this.prisma.patient.findUnique({ where: { id: patientId }, select: { id: true } });
    if (!patient) throw Errors.notFound('Patient');
    const care = await this.hasCareRelationship(ctx.staffId, ctx.scope.hospitalId, patientId);
    let mode: AccessMode = 'care';
    if (!care) {
      if (!breakGlassReason) {
        throw Errors.forbidden(
          'You have no care relationship with this patient here. Give an emergency access reason to continue; it will be audited.',
          'CARE_RELATIONSHIP_REQUIRED',
        );
      }
      mode = 'break_glass';
    }
    await this.audit.record({
      actorType: 'USER',
      actorUserId: ctx.auth.userId,
      action: mode === 'break_glass' ? 'clinical.break_glass' : 'clinical.read',
      entityType: 'Patient',
      entityId: patientId,
      hospitalId: ctx.scope.hospitalId,
      organizationId: ctx.scope.organizationId,
      accessVia: ctx.scope.via,
      requestId: ctx.actor.client?.requestId ?? null,
      ipAddress: ctx.actor.client?.ipAddress ?? null,
      userAgent: ctx.actor.client?.userAgent ?? null,
      // The justification is kept for review; it is the staff member's words, not clinical data.
      metadata: mode === 'break_glass' ? { what, breakGlassReason: breakGlassReason! } : { what },
    });
    return mode;
  }

  /** Other hospitals' records are shown only with the patient's granted cross-hospital consent. */
  async crossHospitalAllowed(patientId: string): Promise<boolean> {
    const consent = await this.prisma.patientConsent.findFirst({ where: { patientId, type: 'CROSS_HOSPITAL_SHARING', status: 'GRANTED' }, select: { id: true } });
    return Boolean(consent);
  }
}
