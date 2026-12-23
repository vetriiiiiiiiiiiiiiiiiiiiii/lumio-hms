import type { ClinicalNote, Diagnosis, Prisma, Vital } from '@lumio/db';
import { num } from './context';

export function toDiagnosisView(d: Diagnosis) {
  return {
    id: d.id,
    consultationId: d.consultationId,
    visitId: d.visitId,
    description: d.description,
    icdCode: d.icdCode,
    type: d.type,
    isPrimary: d.isPrimary,
    status: d.status,
    statusReason: d.statusReason,
    createdAt: d.createdAt.toISOString(),
  };
}

export function toVitalView(v: Vital & { recordedBy?: { user: { fullName: string } } }) {
  const weight = num(v.weightKg);
  const height = num(v.heightCm);
  return {
    id: v.id,
    visitId: v.visitId,
    recordedAt: v.recordedAt.toISOString(),
    recordedBy: v.recordedBy?.user.fullName ?? null,
    temperatureC: num(v.temperatureC),
    pulseBpm: v.pulseBpm,
    respiratoryRate: v.respiratoryRate,
    systolicMmHg: v.systolicMmHg,
    diastolicMmHg: v.diastolicMmHg,
    spo2Percent: v.spo2Percent,
    weightKg: weight,
    heightCm: height,
    /** Derived, never stored. */
    bmi: weight && height ? Math.round((weight / (height / 100) ** 2) * 10) / 10 : null,
    bloodGlucoseMgDl: v.bloodGlucoseMgDl,
    painScore: v.painScore,
    notes: v.notes,
    enteredInError: v.enteredInError,
    errorReason: v.errorReason,
  };
}

export function toNoteView(n: ClinicalNote & { author: { user: { fullName: string } } }) {
  return { id: n.id, visitId: n.visitId, text: n.text, addendumToId: n.addendumToId, author: n.author.user.fullName, createdAt: n.createdAt.toISOString() };
}

export const PRESCRIPTION_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  prescriber: { select: { id: true, user: { select: { fullName: true } }, doctorProfile: { select: { specialization: true, qualifications: true, registrationNumber: true, registrationCouncil: true } } } },
} satisfies Prisma.PrescriptionInclude;

export type PrescriptionRow = Prisma.PrescriptionGetPayload<{ include: typeof PRESCRIPTION_INCLUDE }>;

export function toPrescriptionView(p: PrescriptionRow) {
  return {
    id: p.id,
    prescriptionNumber: p.prescriptionNumber,
    visitId: p.visitId,
    consultationId: p.consultationId,
    status: p.status,
    version: p.version,
    supersedesId: p.supersedesId,
    notes: p.notes,
    finalizedAt: p.finalizedAt?.toISOString() ?? null,
    cancelledAt: p.cancelledAt?.toISOString() ?? null,
    cancelReason: p.cancelReason,
    createdAt: p.createdAt.toISOString(),
    prescriber: {
      staffId: p.prescriber.id,
      fullName: p.prescriber.user.fullName,
      specialization: p.prescriber.doctorProfile?.specialization ?? null,
      qualifications: p.prescriber.doctorProfile?.qualifications ?? null,
      registrationNumber: p.prescriber.doctorProfile?.registrationNumber ?? null,
      registrationCouncil: p.prescriber.doctorProfile?.registrationCouncil ?? null,
    },
    items: p.items.map((i) => ({
      id: i.id,
      medicineName: i.medicineName,
      strength: i.strength,
      form: i.form,
      dose: i.dose,
      route: i.route,
      frequency: i.frequency,
      durationDays: i.durationDays,
      quantity: num(i.quantity),
      timing: i.timing,
      instructions: i.instructions,
      medicineId: i.medicineId,
    })),
  };
}
