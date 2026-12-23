import { Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import type { AllergyInput, EnteredInErrorInput, HealthAnswers, MedicalHistoryInput, RecordStatusInput, VitalInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { dbScope } from '../common/prisma/db-scope';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from './care-access.service';
import { has, requireStaff, type ClinicalCtx } from './context';
import { clinicalEvent } from './events';
import { loadHealthProfile, saveHealthProfile } from './health-profile';
import { toVitalView } from './views';

/** Vitals, allergies and medical history: patient-level records written by doctors and nurses. */
@Injectable()
export class RecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
  ) {}

  private writer(ctx: ClinicalCtx) {
    const staffId = requireStaff(ctx);
    if (!has(ctx, 'consultation.write') && !has(ctx, 'nursing.observation.write')) throw Errors.forbidden('You cannot record clinical information');
    return staffId;
  }

  private async activePatient(patientId: string) {
    const p = await this.prisma.patient.findUnique({ where: { id: patientId }, select: { id: true, status: true } });
    if (!p) throw Errors.notFound('Patient');
    if (p.status === 'MERGED') throw Errors.conflict('This record was merged into another. Use the surviving record.', 'PATIENT_MERGED');
    return p;
  }

  /** Writes need the same care relationship as reads; nurses on duty in this hospital count for vitals and allergies. */
  private async assertWriteAccess(ctx: ClinicalCtx, staffId: string, patientId: string) {
    if (has(ctx, 'nursing.observation.write')) return;
    if (!(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, patientId))) {
      throw Errors.forbidden('You have no care relationship with this patient here', 'CARE_RELATIONSHIP_REQUIRED');
    }
  }

  // ─────────── Vitals ───────────

  async recordVital(ctx: ClinicalCtx, patientId: string, input: VitalInput) {
    const staffId = this.writer(ctx);
    await this.activePatient(patientId);
    await this.assertWriteAccess(ctx, staffId, patientId);
    if (input.visitId) {
      const visit = await this.prisma.visit.findFirst({ where: { id: input.visitId, hospitalId: ctx.scope.hospitalId, patientId } });
      if (!visit) throw Errors.notFound('Visit');
      if (visit.status !== 'OPEN') throw Errors.conflict('This visit is closed', 'VISIT_CLOSED');
    }
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.vital.create({
        data: {
          hospitalId: ctx.scope.hospitalId,
          patientId,
          visitId: input.visitId ?? null,
          recordedById: staffId,
          temperatureC: input.temperatureC,
          pulseBpm: input.pulseBpm,
          respiratoryRate: input.respiratoryRate,
          systolicMmHg: input.systolicMmHg,
          diastolicMmHg: input.diastolicMmHg,
          spo2Percent: input.spo2Percent,
          weightKg: input.weightKg,
          heightCm: input.heightCm,
          bloodGlucoseMgDl: input.bloodGlucoseMgDl,
          painScore: input.painScore,
          notes: input.notes ?? null,
        },
        include: { recordedBy: { select: { user: { select: { fullName: true } } } } },
      });
      await clinicalEvent(this.audit, tx, ctx, 'vital.recorded', 'Vital', v.id, { patientId, visitId: v.visitId });
      return toVitalView(v);
    });
  }

  async listVitals(ctx: ClinicalCtx, patientId: string, breakGlassReason?: string) {
    await this.care.assertRead(ctx, patientId, 'vitals', breakGlassReason);
    const cross = await this.care.crossHospitalAllowed(patientId);
    const rows = await dbScope.widen(cross ? 'all' : [ctx.scope.hospitalId], () =>
      this.prisma.vital.findMany({
        where: { patientId, ...(cross ? {} : { hospitalId: ctx.scope.hospitalId }) },
        orderBy: { recordedAt: 'desc' },
        take: 200,
        include: { recordedBy: { select: { user: { select: { fullName: true } } } } },
      }),
    );
    return rows.map(toVitalView);
  }

  async markVitalInError(ctx: ClinicalCtx, id: string, input: EnteredInErrorInput) {
    const staffId = this.writer(ctx);
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.vital.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!v) throw Errors.notFound('Vital');
      if (v.enteredInError) throw Errors.conflict('Already marked entered in error', 'RECORD_CLOSED');
      if (v.recordedById !== staffId && !has(ctx, 'consultation.write')) throw Errors.forbidden('Only the person who recorded it or a doctor can mark it in error');
      const updated = await tx.vital.update({
        where: { id },
        data: { enteredInError: true, errorReason: input.reason, errorMarkedById: staffId, errorMarkedAt: new Date() },
        include: { recordedBy: { select: { user: { select: { fullName: true } } } } },
      });
      await clinicalEvent(this.audit, tx, ctx, 'vital.entered_in_error', 'Vital', id, { patientId: v.patientId });
      return toVitalView(updated);
    });
  }

  // ─────────── Allergies (shared across hospitals for safety) ───────────

  async listAllergies(ctx: ClinicalCtx, patientId: string, includeInactive: boolean, breakGlassReason?: string) {
    await this.care.assertRead(ctx, patientId, 'allergies', breakGlassReason);
    const rows = await this.prisma.allergy.findMany({
      where: { patientId, ...(includeInactive ? {} : { status: 'ACTIVE' }) },
      orderBy: { createdAt: 'asc' },
      include: { hospital: { select: { name: true } }, recordedBy: { select: { user: { select: { fullName: true } } } } },
    });
    return rows.map((a) => ({
      id: a.id,
      allergen: a.allergen,
      category: a.category,
      reaction: a.reaction,
      severity: a.severity,
      status: a.status,
      statusReason: a.statusReason,
      recordedAt: a.hospital.name,
      recordedBy: a.recordedBy.user.fullName,
      createdAt: a.createdAt.toISOString(),
    }));
  }

  async addAllergy(ctx: ClinicalCtx, patientId: string, input: AllergyInput) {
    const staffId = this.writer(ctx);
    await this.activePatient(patientId);
    await this.assertWriteAccess(ctx, staffId, patientId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await tx.allergy.create({ data: { patientId, hospitalId: ctx.scope.hospitalId, recordedById: staffId, ...input, reaction: input.reaction ?? null } });
        await clinicalEvent(this.audit, tx, ctx, 'allergy.recorded', 'Allergy', a.id, { patientId, category: a.category, severity: a.severity });
        return { id: a.id, allergen: a.allergen, category: a.category, reaction: a.reaction, severity: a.severity, status: a.status };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('This allergy is already recorded', 'ALLERGY_EXISTS');
      throw e;
    }
  }

  /** The patient's own answers to the health questions (null when never asked). */
  async healthProfile(ctx: ClinicalCtx, patientId: string, breakGlassReason?: string) {
    await this.care.assertRead(ctx, patientId, 'health_profile', breakGlassReason);
    return { profile: await loadHealthProfile(this.prisma, patientId) };
  }

  /** A nurse or the treating doctor asks the questions again, or corrects an answer with the patient. */
  async updateHealthProfile(ctx: ClinicalCtx, patientId: string, input: HealthAnswers) {
    const staffId = this.writer(ctx);
    await this.activePatient(patientId);
    await this.assertWriteAccess(ctx, staffId, patientId);
    return this.prisma.$transaction(async (tx) => {
      const profile = await saveHealthProfile(tx, patientId, input, { userId: ctx.auth.userId, via: 'STAFF' });
      await clinicalEvent(this.audit, tx, ctx, 'patient.health_profile_updated', 'Patient', patientId, { via: 'STAFF', allergies: profile.allergies.length });
      return { profile };
    });
  }

  async setAllergyStatus(ctx: ClinicalCtx, id: string, input: RecordStatusInput) {
    const staffId = this.writer(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.allergy.findUnique({ where: { id } });
      if (!a) throw Errors.notFound('Allergy');
      await this.assertWriteAccess(ctx, staffId, a.patientId);
      if (a.status === 'ENTERED_IN_ERROR') throw Errors.conflict('This entry was marked entered in error', 'RECORD_CLOSED');
      if (input.status === 'RESOLVED') throw Errors.badRequest('Allergies are ACTIVE, INACTIVE or ENTERED_IN_ERROR', 'VALIDATION_FAILED');
      const updated = await tx.allergy.update({ where: { id }, data: { status: input.status, statusReason: input.reason ?? null } });
      await clinicalEvent(this.audit, tx, ctx, 'allergy.status_changed', 'Allergy', id, { patientId: a.patientId, status: input.status });
      return { id: updated.id, status: updated.status, statusReason: updated.statusReason };
    }).catch((e: unknown) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('An active entry for this allergen already exists', 'ALLERGY_EXISTS');
      throw e;
    });
  }

  // ─────────── Medical history ───────────

  async listHistory(ctx: ClinicalCtx, patientId: string, breakGlassReason?: string) {
    await this.care.assertRead(ctx, patientId, 'medical_history', breakGlassReason);
    const cross = await this.care.crossHospitalAllowed(patientId);
    const rows = await dbScope.widen(cross ? 'all' : [ctx.scope.hospitalId], () =>
      this.prisma.medicalHistoryEntry.findMany({
        where: { patientId, ...(cross ? {} : { hospitalId: ctx.scope.hospitalId }) },
        orderBy: [{ type: 'asc' }, { createdAt: 'asc' }],
        include: { hospital: { select: { name: true } }, recordedBy: { select: { user: { select: { fullName: true } } } } },
      }),
    );
    return rows.map((h) => ({
      id: h.id,
      type: h.type,
      description: h.description,
      since: h.since,
      status: h.status,
      statusReason: h.statusReason,
      recordedAt: h.hospital.name,
      recordedBy: h.recordedBy.user.fullName,
      createdAt: h.createdAt.toISOString(),
    }));
  }

  async addHistory(ctx: ClinicalCtx, patientId: string, input: MedicalHistoryInput) {
    const staffId = this.writer(ctx);
    await this.activePatient(patientId);
    await this.assertWriteAccess(ctx, staffId, patientId);
    return this.prisma.$transaction(async (tx) => {
      const h = await tx.medicalHistoryEntry.create({ data: { patientId, hospitalId: ctx.scope.hospitalId, recordedById: staffId, type: input.type, description: input.description, since: input.since ?? null } });
      await clinicalEvent(this.audit, tx, ctx, 'medical_history.recorded', 'MedicalHistoryEntry', h.id, { patientId, type: h.type });
      return { id: h.id, type: h.type, description: h.description, since: h.since, status: h.status };
    });
  }

  async setHistoryStatus(ctx: ClinicalCtx, id: string, input: RecordStatusInput) {
    const staffId = this.writer(ctx);
    return this.prisma.$transaction(async (tx) => {
      const h = await tx.medicalHistoryEntry.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!h) throw Errors.notFound('History entry');
      await this.assertWriteAccess(ctx, staffId, h.patientId);
      if (h.status === 'ENTERED_IN_ERROR') throw Errors.conflict('This entry was marked entered in error', 'RECORD_CLOSED');
      const updated = await tx.medicalHistoryEntry.update({ where: { id }, data: { status: input.status, statusReason: input.reason ?? null } });
      await clinicalEvent(this.audit, tx, ctx, 'medical_history.status_changed', 'MedicalHistoryEntry', id, { patientId: h.patientId, status: input.status });
      return { id: updated.id, status: updated.status, statusReason: updated.statusReason };
    });
  }
}
