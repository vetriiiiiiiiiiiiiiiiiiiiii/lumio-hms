import { Injectable } from '@nestjs/common';
import { nextReadableId } from '@lumio/db';
import type { PrescriptionCancelInput, PrescriptionDraftInput, PrescriptionFinalizeInput, PrescriptionItemInput } from '@lumio/validation';
import { PharmacyService } from '../pharmacy/pharmacy.service';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { allergyConflicts } from './allergy';
import { reportedAllergens, withReported } from './health-profile';
import { CareAccessService } from './care-access.service';
import { has, requireStaff, type ClinicalCtx, type Tx } from './context';
import { clinicalEvent } from './events';
import { PRESCRIPTION_INCLUDE, toPrescriptionView } from './views';

@Injectable()
export class PrescriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
    private readonly pharmacy: PharmacyService,
  ) {}

  private assertPrescriber(ctx: ClinicalCtx, doctorStaffId: string, permission: 'prescription.create' | 'prescription.finalize') {
    const staffId = requireStaff(ctx);
    if (!has(ctx, permission)) throw Errors.forbidden(permission === 'prescription.finalize' ? 'Only authorized clinicians can finalize prescriptions' : 'You cannot write prescriptions');
    if (staffId !== doctorStaffId) throw Errors.forbidden('Only the treating doctor can prescribe for this visit', 'NOT_TREATING_DOCTOR');
    return staffId;
  }

  private async lock(tx: Tx, ctx: ClinicalCtx, id: string) {
    await tx.$queryRaw`SELECT id FROM prescriptions WHERE id = ${id}::uuid FOR UPDATE`;
    const p = await tx.prescription.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: PRESCRIPTION_INCLUDE });
    if (!p) throw Errors.notFound('Prescription');
    return p;
  }

  /** A picked medicine must be in this hospital's active catalogue. */
  private async assertCatalogue(tx: Tx, ctx: ClinicalCtx, items: PrescriptionItemInput[]) {
    const ids = [...new Set(items.map((i) => i.medicineId).filter((x): x is string => Boolean(x)))];
    if (ids.length && (await tx.medicine.count({ where: { id: { in: ids }, hospitalId: ctx.scope.hospitalId, isActive: true } })) !== ids.length)
      throw Errors.badRequest('A chosen medicine is no longer in the pharmacy catalogue. Pick it again.', 'MEDICINE_NOT_AVAILABLE');
  }

  private itemRows(items: PrescriptionItemInput[]) {
    return items.map((i, n) => ({
      sortOrder: n + 1,
      medicineName: i.medicineName,
      strength: i.strength ?? null,
      form: i.form ?? null,
      dose: i.dose,
      route: i.route,
      frequency: i.frequency,
      durationDays: i.durationDays ?? null,
      quantity: i.quantity ?? null,
      timing: i.timing,
      instructions: i.instructions ?? null,
      medicineId: i.medicineId ?? null,
    }));
  }

  /** New draft on a consultation (one open draft at a time). */
  async createDraft(ctx: ClinicalCtx, consultationId: string, input: PrescriptionDraftInput) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${consultationId}::uuid FOR UPDATE`;
      const c = await tx.consultation.findFirst({ where: { id: consultationId, hospitalId: ctx.scope.hospitalId }, include: { visit: { select: { status: true } } } });
      if (!c) throw Errors.notFound('Consultation');
      const staffId = this.assertPrescriber(ctx, c.doctorStaffId, 'prescription.create');
      if (c.status !== 'DRAFT') throw Errors.conflict('The consultation is finalized. Revise an existing prescription instead.', 'CONSULTATION_FINALIZED');
      if (await tx.prescription.count({ where: { consultationId, status: 'DRAFT' } })) throw Errors.conflict('There is already a draft prescription for this consultation', 'DRAFT_PRESCRIPTION_OPEN');
      await this.assertCatalogue(tx, ctx, input.items);
      const p = await tx.prescription.create({
        data: {
          prescriptionNumber: await nextReadableId(tx, 'PRESCRIPTION'),
          hospitalId: ctx.scope.hospitalId,
          patientId: c.patientId,
          visitId: c.visitId,
          consultationId,
          prescriberStaffId: staffId,
          notes: input.notes ?? null,
          items: { create: this.itemRows(input.items) },
        },
        include: PRESCRIPTION_INCLUDE,
      });
      await clinicalEvent(this.audit, tx, ctx, 'prescription.drafted', 'Prescription', p.id, { prescriptionNumber: p.prescriptionNumber, items: p.items.length });
      return toPrescriptionView(p);
    });
  }

  /** Replace the items of a draft. */
  async updateDraft(ctx: ClinicalCtx, id: string, input: PrescriptionDraftInput) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      this.assertPrescriber(ctx, p.prescriberStaffId, 'prescription.create');
      if (p.status !== 'DRAFT') throw Errors.conflict('A finalized prescription cannot be edited. Create a revision.', 'PRESCRIPTION_FINALIZED');
      await this.assertCatalogue(tx, ctx, input.items);
      await tx.prescriptionItem.deleteMany({ where: { prescriptionId: id } });
      await tx.prescription.update({ where: { id }, data: { notes: input.notes ?? null, items: { create: this.itemRows(input.items) } } });
      const updated = await tx.prescription.findUniqueOrThrow({ where: { id }, include: PRESCRIPTION_INCLUDE });
      await clinicalEvent(this.audit, tx, ctx, 'prescription.draft_saved', 'Prescription', id, { items: updated.items.length });
      return toPrescriptionView(updated);
    });
  }

  async discardDraft(ctx: ClinicalCtx, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      this.assertPrescriber(ctx, p.prescriberStaffId, 'prescription.create');
      if (p.status !== 'DRAFT') throw Errors.conflict('Only drafts can be discarded. Cancel a finalized prescription instead.', 'PRESCRIPTION_FINALIZED');
      await tx.prescription.delete({ where: { id } });
      await clinicalEvent(this.audit, tx, ctx, 'prescription.discarded', 'Prescription', id, { prescriptionNumber: p.prescriptionNumber });
      return { discarded: true };
    });
  }

  /** Finalize a draft (only clinicians with prescription.finalize). A revision supersedes its predecessor. */
  async finalize(ctx: ClinicalCtx, id: string, input: PrescriptionFinalizeInput) {
    return this.prisma.$transaction((tx) => this.finalizeInTx(tx, ctx, id, input));
  }

  async finalizeInTx(tx: Tx, ctx: ClinicalCtx, id: string, input: PrescriptionFinalizeInput) {
    const p = await this.lock(tx, ctx, id);
    this.assertPrescriber(ctx, p.prescriberStaffId, 'prescription.finalize');
    if (p.status !== 'DRAFT') throw Errors.conflict('This prescription is not a draft', 'PRESCRIPTION_FINALIZED');
    if (p.items.length === 0) throw Errors.badRequest('Add at least one medicine', 'PRESCRIPTION_EMPTY');
    const allergies = await tx.allergy.findMany({ where: { patientId: p.patientId, status: 'ACTIVE', category: 'DRUG' }, select: { allergen: true } });
    const conflicts = allergyConflicts(p.items, withReported(allergies, await reportedAllergens(tx, p.patientId), (allergen) => ({ allergen })).map((a) => a.allergen));
    if (conflicts.length && !input.overrideAllergyReason) {
      throw Errors.conflict(
        `Possible allergy: ${conflicts.map((c) => `${c.medicine} (allergic to ${c.allergen})`).join('; ')}. Change the medicine or give an override reason.`,
        'ALLERGY_CONFLICT',
      );
    }
    if (p.supersedesId) {
      const prev = await tx.prescription.findUniqueOrThrow({ where: { id: p.supersedesId } });
      if (prev.status !== 'FINALIZED') throw Errors.conflict('The prescription this revises is no longer active', 'PRESCRIPTION_CLOSED');
      await tx.prescription.update({ where: { id: prev.id }, data: { status: 'SUPERSEDED' } });
      await this.pharmacy.withdraw(tx, ctx, prev.id, 'The doctor changed this prescription');
    }
    await tx.prescription.update({ where: { id }, data: { status: 'FINALIZED', finalizedAt: new Date() } });
    const updated = await tx.prescription.findUniqueOrThrow({ where: { id }, include: PRESCRIPTION_INCLUDE });
    await clinicalEvent(
      this.audit,
      tx,
      ctx,
      'prescription.finalized',
      'Prescription',
      id,
      { prescriptionNumber: p.prescriptionNumber, version: p.version, items: p.items.length, allergyOverride: conflicts.length > 0, ...(conflicts.length ? { overrideReason: input.overrideAllergyReason! } : {}) },
      { eventType: 'prescription.created', payload: { prescriptionId: id, patientId: p.patientId, visitId: p.visitId, supersedesId: p.supersedesId } },
    );
    // The patient's file is already closed (a later change): the pharmacy gets the new version at once.
    const c = await tx.consultation.findUniqueOrThrow({ where: { id: p.consultationId }, select: { status: true } });
    if (c.status === 'FINALIZED') await this.pharmacy.sendVisit(tx, ctx, p.visitId);
    return toPrescriptionView(updated);
  }

  /** New draft copying a finalized prescription; finalizing it supersedes the original. */
  async revise(ctx: ClinicalCtx, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      const staffId = this.assertPrescriber(ctx, p.prescriberStaffId, 'prescription.create');
      if (p.status !== 'FINALIZED') throw Errors.conflict('Only a finalized prescription can be revised', 'PRESCRIPTION_NOT_FINALIZED');
      if (await tx.prescription.findUnique({ where: { supersedesId: id } })) throw Errors.conflict('A revision of this prescription already exists', 'REVISION_EXISTS');
      const draft = await tx.prescription.create({
        data: {
          prescriptionNumber: await nextReadableId(tx, 'PRESCRIPTION'),
          hospitalId: p.hospitalId,
          patientId: p.patientId,
          visitId: p.visitId,
          consultationId: p.consultationId,
          prescriberStaffId: staffId,
          version: p.version + 1,
          supersedesId: p.id,
          notes: p.notes,
          items: {
            create: p.items.map((i) => ({
              sortOrder: i.sortOrder,
              medicineName: i.medicineName,
              strength: i.strength,
              form: i.form,
              dose: i.dose,
              route: i.route,
              frequency: i.frequency,
              durationDays: i.durationDays,
              quantity: i.quantity,
              timing: i.timing,
              instructions: i.instructions,
              medicineId: i.medicineId,
            })),
          },
        },
        include: PRESCRIPTION_INCLUDE,
      });
      await clinicalEvent(this.audit, tx, ctx, 'prescription.revision_started', 'Prescription', draft.id, { supersedesId: id, version: draft.version });
      return toPrescriptionView(draft);
    });
  }

  async cancel(ctx: ClinicalCtx, id: string, input: PrescriptionCancelInput) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      this.assertPrescriber(ctx, p.prescriberStaffId, 'prescription.finalize');
      if (p.status !== 'FINALIZED') throw Errors.conflict('Only a finalized prescription can be cancelled', 'PRESCRIPTION_NOT_FINALIZED');
      await tx.prescription.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: input.reason } });
      await this.pharmacy.withdraw(tx, ctx, id, 'The doctor cancelled this prescription');
      const updated = await tx.prescription.findUniqueOrThrow({ where: { id }, include: PRESCRIPTION_INCLUDE });
      await clinicalEvent(this.audit, tx, ctx, 'prescription.cancelled', 'Prescription', id, { prescriptionNumber: p.prescriptionNumber }, {
        eventType: 'prescription.cancelled',
        payload: { prescriptionId: id, patientId: p.patientId },
      });
      return toPrescriptionView(updated);
    });
  }

  /** Printable view: prescription plus hospital and patient identity. */
  async printView(ctx: ClinicalCtx, id: string, breakGlassReason?: string) {
    const p = await this.prisma.prescription.findFirst({
      where: { id, hospitalId: ctx.scope.hospitalId },
      include: {
        ...PRESCRIPTION_INCLUDE,
        hospital: { select: { name: true, addressLine1: true, city: true, state: true, phone: true, email: true } },
        patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        visit: { select: { visitNumber: true, department: { select: { name: true } } } },
        consultation: { select: { diagnoses: { where: { status: { not: 'ENTERED_IN_ERROR' } }, select: { description: true, icdCode: true, isPrimary: true } }, followUpInstructions: true } },
      },
    });
    if (!p) throw Errors.notFound('Prescription');
    await this.care.assertRead(ctx, p.patientId, 'prescription_print', breakGlassReason);
    const allergies = await this.prisma.allergy.findMany({ where: { patientId: p.patientId, status: 'ACTIVE' }, select: { allergen: true, severity: true } });
    const reported = await reportedAllergens(this.prisma, p.patientId);
    return {
      ...toPrescriptionView(p),
      hospital: p.hospital,
      patient: { ...p.patient, dateOfBirth: p.patient.dateOfBirth.toISOString().slice(0, 10) },
      visit: { visitNumber: p.visit.visitNumber, department: p.visit.department.name },
      diagnoses: p.consultation.diagnoses,
      followUpInstructions: p.consultation.followUpInstructions,
      allergies: withReported<{ allergen: string; severity: string }>(allergies, reported, (allergen) => ({ allergen, severity: 'UNKNOWN' })),
      /** Only finalized prescriptions are valid documents; drafts print with a watermark. */
      isFinal: p.status === 'FINALIZED',
    };
  }
}
