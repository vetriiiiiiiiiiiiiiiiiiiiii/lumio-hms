import { Injectable } from '@nestjs/common';
import type { Consultation, Prisma } from '@lumio/db';
import type {
  ClinicalNoteInput,
  ConsultationAmendInput,
  ConsultationDraftInput,
  DiagnosisInput,
  DiagnosisUpdateInput,
  FinalizeConsultationInput,
} from '@lumio/validation';
import { PharmacyService } from '../pharmacy/pharmacy.service';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { dbScope } from '../common/prisma/db-scope';
import { PrismaService } from '../common/prisma/prisma.service';
import { BookingEngine } from '../scheduling/booking.engine';
import { CareAccessService } from './care-access.service';
import { has, requireStaff, type ClinicalCtx, type Tx } from './context';
import { clinicalEvent } from './events';
import { PrescriptionsService } from './prescriptions.service';
import { loadHealthProfile } from './health-profile';
import { journeysFor, pendingTests, visitsWithVitals } from './journey';
import { toDiagnosisView, toNoteView, toPrescriptionView, toVitalView, PRESCRIPTION_INCLUDE } from './views';

const CONTENT_FIELDS = ['chiefComplaint', 'historyOfPresentIllness', 'pastHistory', 'examinationFindings', 'assessment', 'plan', 'followUpInstructions'] as const;

@Injectable()
export class ConsultationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
    private readonly engine: BookingEngine,
    private readonly prescriptions: PrescriptionsService,
    private readonly pharmacy: PharmacyService,
  ) {}

  async loadVisit(ctx: ClinicalCtx, visitId: string, db: Tx | PrismaService = this.prisma) {
    const visit = await db.visit.findFirst({
      where: { id: visitId, hospitalId: ctx.scope.hospitalId },
      include: {
        department: { select: { id: true, name: true } },
        doctor: { select: { id: true, user: { select: { fullName: true } } } },
        appointment: { select: { id: true, appointmentNumber: true, status: true, startAt: true, reason: true, source: true } },
      },
    });
    if (!visit) throw Errors.notFound('Visit');
    return visit;
  }

  /** The doctor of the visit, with consultation.write, acting as staff of this hospital. */
  private assertTreatingDoctor(ctx: ClinicalCtx, doctorStaffId: string) {
    const staffId = requireStaff(ctx);
    if (!has(ctx, 'consultation.write')) throw Errors.forbidden('You cannot record consultations');
    if (staffId !== doctorStaffId) throw Errors.forbidden('Only the treating doctor can change this consultation', 'NOT_TREATING_DOCTOR');
    return staffId;
  }

  private async lockConsultation(tx: Tx, ctx: ClinicalCtx, id: string) {
    await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.consultation.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
    if (!c) throw Errors.notFound('Consultation');
    return c;
  }

  /** Everything the doctor needs on one screen. */
  async workspace(ctx: ClinicalCtx, visitId: string, breakGlassReason?: string) {
    const visit = await this.loadVisit(ctx, visitId);
    await this.care.assertRead(ctx, visit.patientId, 'consultation_workspace', breakGlassReason);
    // Consented patients: history recorded at other hospitals is visible (see historyScope).
    const cross = await this.care.crossHospitalAllowed(visit.patientId);
    return dbScope.widen(cross ? 'all' : [ctx.scope.hospitalId], () => this.workspaceData(ctx, visit));
  }

  private async workspaceData(ctx: ClinicalCtx, visit: Awaited<ReturnType<ConsultationsService['loadVisit']>>) {
    const visitId = visit.id;
    const [patient, healthProfile, consultation, vitals, notes, prescriptions, followUp, referrals] = await Promise.all([
      this.prisma.patient.findUniqueOrThrow({
        where: { id: visit.patientId },
        select: {
          id: true,
          globalPatientId: true,
          fullName: true,
          dateOfBirth: true,
          gender: true,
          allergies: { where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { id: true, allergen: true, category: true, reaction: true, severity: true } },
          medicalHistory: {
            where: { status: 'ACTIVE', type: 'CONDITION', ...(await this.historyScope(ctx, visit.patientId)) },
            orderBy: { createdAt: 'asc' },
            select: { id: true, type: true, description: true, since: true },
          },
        },
      }),
      loadHealthProfile(this.prisma, visit.patientId),
      this.prisma.consultation.findUnique({ where: { visitId }, include: { diagnoses: { orderBy: { createdAt: 'asc' } } } }),
      this.prisma.vital.findMany({ where: { visitId }, orderBy: { recordedAt: 'desc' }, include: { recordedBy: { select: { user: { select: { fullName: true } } } } } }),
      this.prisma.clinicalNote.findMany({ where: { visitId }, orderBy: { createdAt: 'asc' }, include: { author: { select: { user: { select: { fullName: true } } } } } }),
      this.prisma.prescription.findMany({ where: { visitId }, orderBy: { createdAt: 'asc' }, include: PRESCRIPTION_INCLUDE }),
      this.prisma.followUp.findFirst({ where: { visitId, status: { in: ['PLANNED', 'BOOKED'] } }, include: { appointment: { select: { appointmentNumber: true, startAt: true } } } }),
      this.prisma.referral.findMany({
        where: { visitId },
        orderBy: { createdAt: 'asc' },
        include: { toDepartment: { select: { name: true } }, toDoctor: { select: { user: { select: { fullName: true } } } } },
      }),
    ]);
    const canWrite = ctx.staffId === visit.doctorStaffId && has(ctx, 'consultation.write');
    return {
      visit: {
        id: visit.id,
        visitNumber: visit.visitNumber,
        tokenNumber: visit.tokenNumber,
        status: visit.status,
        checkedInAt: visit.checkedInAt.toISOString(),
        department: visit.department,
        doctor: { staffId: visit.doctor.id, fullName: visit.doctor.user.fullName },
        appointment: visit.appointment ? { ...visit.appointment, startAt: visit.appointment.startAt.toISOString() } : null,
      },
      patient: { ...patient, dateOfBirth: patient.dateOfBirth.toISOString().slice(0, 10), conditions: patient.medicalHistory, medicalHistory: undefined, healthProfile },
      consultation: consultation ? this.toView(consultation) : null,
      diagnoses: consultation ? consultation.diagnoses.map(toDiagnosisView) : [],
      vitals: vitals.map(toVitalView),
      notes: notes.map(toNoteView),
      prescriptions: prescriptions.map(toPrescriptionView),
      followUp: followUp
        ? {
            id: followUp.id,
            recommendedDate: followUp.recommendedDate.toISOString().slice(0, 10),
            notes: followUp.notes,
            status: followUp.status,
            appointment: followUp.appointment ? { ...followUp.appointment, startAt: followUp.appointment.startAt.toISOString() } : null,
          }
        : null,
      referrals: referrals.map((r) => ({
        id: r.id,
        status: r.status,
        urgency: r.urgency,
        reason: r.reason,
        to: r.toDoctor?.user.fullName ?? r.toDepartment?.name ?? r.externalFacility,
        createdAt: r.createdAt.toISOString(),
      })),
      permissions: {
        canWrite,
        canPrescribe: canWrite && has(ctx, 'prescription.create'),
        canFinalizePrescription: canWrite && has(ctx, 'prescription.finalize'),
        canRecordVitals: Boolean(ctx.staffId) && (has(ctx, 'consultation.write') || has(ctx, 'nursing.observation.write')),
      },
    };
  }

  /** Medical history recorded elsewhere is shown only with cross-hospital consent. */
  private async historyScope(ctx: ClinicalCtx, patientId: string): Promise<Prisma.MedicalHistoryEntryWhereInput> {
    return (await this.care.crossHospitalAllowed(patientId)) ? {} : { hospitalId: ctx.scope.hospitalId };
  }

  toView(c: Consultation) {
    return {
      id: c.id,
      visitId: c.visitId,
      status: c.status,
      version: c.version,
      chiefComplaint: c.chiefComplaint,
      historyOfPresentIllness: c.historyOfPresentIllness,
      pastHistory: c.pastHistory,
      examinationFindings: c.examinationFindings,
      assessment: c.assessment,
      plan: c.plan,
      followUpInstructions: c.followUpInstructions,
      releasedToPatient: c.releasedToPatient,
      startedAt: c.startedAt.toISOString(),
      finalizedAt: c.finalizedAt?.toISOString() ?? null,
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  /** Starts the consultation and moves the appointment into IN_CONSULTATION. Idempotent. */
  async start(ctx: ClinicalCtx, visitId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM visits WHERE id = ${visitId}::uuid FOR UPDATE`;
      const visit = await this.loadVisit(ctx, visitId, tx);
      const staffId = this.assertTreatingDoctor(ctx, visit.doctorStaffId);
      const existing = await tx.consultation.findUnique({ where: { visitId } });
      if (existing) return this.toView(existing);
      if (visit.status !== 'OPEN') throw Errors.conflict('This visit is closed', 'VISIT_CLOSED');
      if (visit.appointment && visit.appointment.status === 'CHECKED_IN') {
        await this.engine.changeStatusInTx(tx, visit.appointment.id, ctx.scope.hospitalId, ctx.scope.organizationId, 'IN_CONSULTATION', ctx.actor);
      }
      const c = await tx.consultation.create({ data: { hospitalId: ctx.scope.hospitalId, visitId, patientId: visit.patientId, doctorStaffId: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'consultation.created', 'Consultation', c.id, { visitId, patientId: visit.patientId });
      return this.toView(c);
    });
  }

  async saveDraft(ctx: ClinicalCtx, id: string, input: ConsultationDraftInput) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockConsultation(tx, ctx, id);
      this.assertTreatingDoctor(ctx, c.doctorStaffId);
      if (c.status !== 'DRAFT') throw Errors.conflict('This consultation is finalized. Amend it instead.', 'CONSULTATION_FINALIZED');
      const updated = await tx.consultation.update({ where: { id }, data: input });
      await clinicalEvent(this.audit, tx, ctx, 'consultation.draft_saved', 'Consultation', id, { fields: Object.keys(input).join(',') });
      return this.toView(updated);
    });
  }

  private snapshot(c: Consultation, diagnoses: Array<{ id: string; description: string; icdCode: string | null; type: string; isPrimary: boolean; status: string }>) {
    const s: Record<string, unknown> = { version: c.version, status: c.status };
    for (const f of CONTENT_FIELDS) s[f] = c[f];
    s.diagnoses = diagnoses.map((d) => ({ id: d.id, description: d.description, icdCode: d.icdCode, type: d.type, isPrimary: d.isPrimary, status: d.status }));
    return s as Prisma.InputJsonValue;
  }

  /**
   * Finalize: needs a chief complaint and an assessment or diagnosis, and no unfinished prescriptions. Completes the visit,
   * so it stops while tests are pending (the patient still has to come back) unless the doctor says to close anyway.
   */
  async finalize(ctx: ClinicalCtx, id: string, input: FinalizeConsultationInput) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockConsultation(tx, ctx, id);
      const staffId = this.assertTreatingDoctor(ctx, c.doctorStaffId);
      if (c.status !== 'DRAFT') throw Errors.conflict('This consultation is already finalized', 'CONSULTATION_FINALIZED');
      const diagnoses = await tx.diagnosis.findMany({ where: { consultationId: id, status: { not: 'ENTERED_IN_ERROR' } } });
      const missing: string[] = [];
      if (!c.chiefComplaint) missing.push('chief complaint');
      if (!c.assessment && diagnoses.length === 0) missing.push('an assessment or a diagnosis');
      if (missing.length) throw Errors.badRequest(`Add ${missing.join(' and ')} before finalizing`, 'CONSULTATION_INCOMPLETE');
      const draft = await tx.prescription.findFirst({ where: { consultationId: id, status: 'DRAFT' }, select: { id: true } });
      if (draft && !input.finalizePrescription) throw Errors.conflict('Finalize or discard the draft prescription first', 'DRAFT_PRESCRIPTION_OPEN');
      const pending = input.closeWithPendingTests ? 0 : await pendingTests(tx, c.visitId);
      if (pending) throw Errors.conflict(`${pending} test${pending === 1 ? ' or scan has' : 's or scans have'} no verified result yet. Wait for the results, or choose to close the visit anyway.`, 'TESTS_PENDING');
      if (draft) await this.prescriptions.finalizeInTx(tx, ctx, draft.id, {});
      const updated = await tx.consultation.update({ where: { id }, data: { status: 'FINALIZED', finalizedAt: new Date(), releasedToPatient: input.releasedToPatient } });
      await tx.consultationVersion.create({ data: { consultationId: id, version: updated.version, snapshot: this.snapshot(updated, diagnoses), createdById: staffId } });
      const visit = await tx.visit.findUniqueOrThrow({ where: { id: c.visitId }, include: { appointment: { select: { id: true, status: true } } } });
      if (visit.appointment && ['CHECKED_IN', 'IN_CONSULTATION'].includes(visit.appointment.status)) {
        if (visit.appointment.status === 'CHECKED_IN') {
          await this.engine.changeStatusInTx(tx, visit.appointment.id, ctx.scope.hospitalId, ctx.scope.organizationId, 'IN_CONSULTATION', ctx.actor);
        }
        await this.engine.changeStatusInTx(tx, visit.appointment.id, ctx.scope.hospitalId, ctx.scope.organizationId, 'COMPLETED', ctx.actor);
        // A follow-up booked into this appointment is now done.
        await tx.followUp.updateMany({ where: { appointmentId: visit.appointment.id, status: 'BOOKED' }, data: { status: 'COMPLETED' } });
      } else if (visit.status === 'OPEN') {
        await tx.visit.update({ where: { id: visit.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
      }
      await clinicalEvent(this.audit, tx, ctx, 'consultation.finalized', 'Consultation', id, { version: updated.version, releasedToPatient: updated.releasedToPatient }, {
        eventType: 'consultation.finalized',
        payload: { consultationId: id, visitId: c.visitId, patientId: c.patientId },
      });
      // Closing the file sends the medicines to the pharmacy: a token is issued without anyone asking for it.
      return { ...this.toView(updated), pharmacy: await this.pharmacy.sendVisit(tx, ctx, c.visitId) };
    });
  }

  /** Amend a finalized consultation: new version with the reason; the earlier version stays readable. */
  async amend(ctx: ClinicalCtx, id: string, input: ConsultationAmendInput) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockConsultation(tx, ctx, id);
      const staffId = this.assertTreatingDoctor(ctx, c.doctorStaffId);
      if (c.status !== 'FINALIZED') throw Errors.conflict('Drafts are edited directly; amend only finalized consultations', 'CONSULTATION_NOT_FINALIZED');
      const { reason, ...changes } = input;
      const changed = Object.entries(changes).filter(([k, v]) => c[k as (typeof CONTENT_FIELDS)[number]] !== v);
      if (changed.length === 0) throw Errors.badRequest('Nothing changed', 'NO_CHANGES');
      const updated = await tx.consultation.update({ where: { id }, data: { ...Object.fromEntries(changed), version: c.version + 1 } });
      const diagnoses = await tx.diagnosis.findMany({ where: { consultationId: id } });
      await tx.consultationVersion.create({ data: { consultationId: id, version: updated.version, snapshot: this.snapshot(updated, diagnoses), reason, createdById: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'consultation.amended', 'Consultation', id, { version: updated.version, fields: changed.map(([k]) => k).join(',') }, {
        eventType: 'consultation.amended',
        payload: { consultationId: id, visitId: c.visitId, patientId: c.patientId },
      });
      return this.toView(updated);
    });
  }

  async versions(ctx: ClinicalCtx, id: string, breakGlassReason?: string) {
    const c = await this.prisma.consultation.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
    if (!c) throw Errors.notFound('Consultation');
    await this.care.assertRead(ctx, c.patientId, 'consultation_versions', breakGlassReason);
    const rows = await this.prisma.consultationVersion.findMany({
      where: { consultationId: id },
      orderBy: { version: 'asc' },
      include: { createdBy: { select: { user: { select: { fullName: true } } } } },
    });
    return rows.map((v) => ({ version: v.version, snapshot: v.snapshot, reason: v.reason, createdBy: v.createdBy.user.fullName, createdAt: v.createdAt.toISOString() }));
  }

  // ─────────── Diagnoses ───────────

  async addDiagnosis(ctx: ClinicalCtx, consultationId: string, input: DiagnosisInput) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.lockConsultation(tx, ctx, consultationId);
      const staffId = this.assertTreatingDoctor(ctx, c.doctorStaffId);
      if (c.status !== 'DRAFT') throw Errors.conflict('Diagnoses are added while the consultation is a draft. Amend the assessment instead.', 'CONSULTATION_FINALIZED');
      if (input.isPrimary) await tx.diagnosis.updateMany({ where: { consultationId, isPrimary: true }, data: { isPrimary: false } });
      const d = await tx.diagnosis.create({
        data: {
          hospitalId: ctx.scope.hospitalId,
          patientId: c.patientId,
          visitId: c.visitId,
          consultationId,
          description: input.description,
          icdCode: input.icdCode ?? null,
          type: input.type,
          isPrimary: input.isPrimary,
          recordedById: staffId,
        },
      });
      await clinicalEvent(this.audit, tx, ctx, 'diagnosis.recorded', 'Diagnosis', d.id, { consultationId, icdCode: d.icdCode, type: d.type });
      return toDiagnosisView(d);
    });
  }

  async updateDiagnosis(ctx: ClinicalCtx, id: string, input: DiagnosisUpdateInput) {
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.diagnosis.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!d) throw Errors.notFound('Diagnosis');
      const c = await this.lockConsultation(tx, ctx, d.consultationId);
      this.assertTreatingDoctor(ctx, c.doctorStaffId);
      if (d.status === 'ENTERED_IN_ERROR') throw Errors.conflict('This diagnosis was marked entered in error', 'RECORD_CLOSED');
      if (c.status === 'FINALIZED' && (input.type !== undefined || input.isPrimary !== undefined)) {
        throw Errors.conflict('After finalizing, a diagnosis can only be resolved or marked entered in error', 'CONSULTATION_FINALIZED');
      }
      if (input.isPrimary) await tx.diagnosis.updateMany({ where: { consultationId: d.consultationId, isPrimary: true, id: { not: id } }, data: { isPrimary: false } });
      const updated = await tx.diagnosis.update({
        where: { id },
        data: { ...input, statusReason: input.statusReason ?? (input.status ? null : undefined), ...(input.status === 'ENTERED_IN_ERROR' ? { isPrimary: false } : {}) },
      });
      await clinicalEvent(this.audit, tx, ctx, 'diagnosis.updated', 'Diagnosis', id, { status: updated.status, type: updated.type });
      return toDiagnosisView(updated);
    });
  }

  // ─────────── Notes ───────────

  async addNote(ctx: ClinicalCtx, visitId: string, input: ClinicalNoteInput) {
    const staffId = requireStaff(ctx);
    if (!has(ctx, 'consultation.write') && !has(ctx, 'nursing.observation.write')) throw Errors.forbidden('You cannot write clinical notes');
    const visit = await this.loadVisit(ctx, visitId);
    if (!(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, visit.patientId)) && staffId !== visit.doctorStaffId && !has(ctx, 'nursing.observation.write')) {
      throw Errors.forbidden('You have no care relationship with this patient here', 'CARE_RELATIONSHIP_REQUIRED');
    }
    return this.prisma.$transaction(async (tx) => {
      if (input.addendumToId) {
        const parent = await tx.clinicalNote.findFirst({ where: { id: input.addendumToId, visitId } });
        if (!parent) throw Errors.notFound('Note');
      }
      const n = await tx.clinicalNote.create({
        data: { hospitalId: ctx.scope.hospitalId, patientId: visit.patientId, visitId, authorStaffId: staffId, text: input.text, addendumToId: input.addendumToId ?? null },
        include: { author: { select: { user: { select: { fullName: true } } } } },
      });
      await clinicalEvent(this.audit, tx, ctx, 'clinical_note.created', 'ClinicalNote', n.id, { visitId, addendum: Boolean(input.addendumToId) });
      return toNoteView(n);
    });
  }

  /** Today's worklist for the signed-in doctor. */
  async worklist(ctx: ClinicalCtx, date: Date) {
    const staffId = requireStaff(ctx);
    const visits = await this.prisma.visit.findMany({
      where: { hospitalId: ctx.scope.hospitalId, doctorStaffId: staffId, queueDate: date, type: 'OPD' },
      orderBy: { tokenNumber: 'asc' },
      include: {
        patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        appointment: { select: { id: true, status: true, startAt: true, source: true, reason: true } },
        consultation: { select: { id: true, status: true } },
        department: { select: { name: true } },
      },
    });
    const [vitals, journeys, referrals, drafts] = await Promise.all([
      visitsWithVitals(this.prisma, visits.map((v) => v.id)),
      journeysFor(this.prisma, visits.map((v) => v.id)),
      this.prisma.referral.findMany({
        where: { hospitalId: ctx.scope.hospitalId, status: 'OPEN', OR: [{ toDoctorStaffId: staffId }, { toDoctorStaffId: null, toDepartment: { staff: { some: { staffId } } } }] },
        orderBy: { createdAt: 'asc' },
        include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, fromDoctor: { select: { user: { select: { fullName: true } } } } },
      }),
      this.prisma.consultation.count({ where: { hospitalId: ctx.scope.hospitalId, doctorStaffId: staffId, status: 'DRAFT' } }),
    ]);
    return {
      date: date.toISOString().slice(0, 10),
      visits: visits.map((v) => ({
        visitId: v.id,
        visitNumber: v.visitNumber,
        tokenNumber: v.tokenNumber,
        visitStatus: v.status,
        checkedInAt: v.checkedInAt.toISOString(),
        department: v.department.name,
        patient: { ...v.patient, dateOfBirth: v.patient.dateOfBirth.toISOString().slice(0, 10) },
        appointment: v.appointment ? { ...v.appointment, startAt: v.appointment.startAt.toISOString() } : null,
        consultation: v.consultation,
        journey: journeys.get(v.id) ?? null,
        vitalsRecorded: vitals.has(v.id),
      })),
      openReferrals: referrals.map((r) => ({ id: r.id, urgency: r.urgency, reason: r.reason, createdAt: r.createdAt.toISOString(), patient: r.patient, from: r.fromDoctor.user.fullName })),
      draftConsultations: drafts,
    };
  }
}
