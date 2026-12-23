import { z } from 'zod';
import { isoDateSchema, uuid } from './common';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const nullableText = (max: number) => text(max).nullable().transform((v) => (v ? v : null));

/** Draft consultation fields. Every field is optional while drafting; PATCH semantics. */
export const consultationDraftSchema = z
  .object({
    chiefComplaint: nullableText(500),
    historyOfPresentIllness: nullableText(5000),
    pastHistory: nullableText(5000),
    examinationFindings: nullableText(5000),
    assessment: nullableText(5000),
    plan: nullableText(5000),
    followUpInstructions: nullableText(2000),
    releasedToPatient: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to save' });
export type ConsultationDraftInput = z.output<typeof consultationDraftSchema>;

/** Amending a finalized consultation: changed fields plus the reason, which is kept with the version. */
export const consultationAmendSchema = z
  .object({
    chiefComplaint: nullableText(500),
    historyOfPresentIllness: nullableText(5000),
    pastHistory: nullableText(5000),
    examinationFindings: nullableText(5000),
    assessment: nullableText(5000),
    plan: nullableText(5000),
    followUpInstructions: nullableText(2000),
    reason: text(500).min(5, 'Explain the amendment (at least 5 characters)'),
  })
  .partial()
  .required({ reason: true })
  .refine((v) => Object.keys(v).length > 1, { message: 'Change at least one field' });
export type ConsultationAmendInput = z.output<typeof consultationAmendSchema>;

export const finalizeConsultationSchema = z.object({
  releasedToPatient: z.boolean().default(true),
  /** Close the visit although ordered tests or scans have no verified results yet. */
  closeWithPendingTests: z.boolean().default(false),
  /** Finalize the open draft prescription as part of closing. */
  finalizePrescription: z.boolean().default(false),
});
export type FinalizeConsultationInput = z.output<typeof finalizeConsultationSchema>;

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const dec = (min: number, max: number) => z.number().min(min).max(max);

export const vitalSchema = z
  .object({
    visitId: uuid.optional(),
    temperatureC: dec(25, 45).optional(),
    pulseBpm: int(20, 250).optional(),
    respiratoryRate: int(4, 80).optional(),
    systolicMmHg: int(50, 300).optional(),
    diastolicMmHg: int(20, 200).optional(),
    spo2Percent: int(40, 100).optional(),
    weightKg: dec(0.3, 400).optional(),
    heightCm: dec(20, 260).optional(),
    bloodGlucoseMgDl: int(10, 1000).optional(),
    painScore: int(0, 10).optional(),
    notes: optText(500),
  })
  .refine((v) => (v.systolicMmHg === undefined) === (v.diastolicMmHg === undefined), { message: 'Enter both systolic and diastolic pressure', path: ['diastolicMmHg'] })
  .refine((v) => v.systolicMmHg === undefined || v.diastolicMmHg === undefined || v.systolicMmHg > v.diastolicMmHg, { message: 'Systolic must be higher than diastolic', path: ['systolicMmHg'] })
  .refine(
    (v) => ['temperatureC', 'pulseBpm', 'respiratoryRate', 'systolicMmHg', 'spo2Percent', 'weightKg', 'heightCm', 'bloodGlucoseMgDl', 'painScore'].some((k) => v[k as keyof typeof v] !== undefined),
    { message: 'Enter at least one reading' },
  );
export type VitalInput = z.output<typeof vitalSchema>;

export const enteredInErrorSchema = z.object({ reason: text(300).min(5, 'Give a reason (at least 5 characters)') });
export type EnteredInErrorInput = z.output<typeof enteredInErrorSchema>;

/** ICD-10: a letter, two digits, optional dot and up to 4 more characters (e.g. I10, E11.9, S72.001A). */
export const icd10Schema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/, 'Use an ICD-10 code such as I10 or E11.9');

export const diagnosisSchema = z.object({
  description: text(300).min(2),
  icdCode: icd10Schema.optional(),
  type: z.enum(['PROVISIONAL', 'FINAL', 'DIFFERENTIAL']).default('PROVISIONAL'),
  isPrimary: z.boolean().default(false),
});
export type DiagnosisInput = z.output<typeof diagnosisSchema>;

export const diagnosisUpdateSchema = z
  .object({
    type: z.enum(['PROVISIONAL', 'FINAL', 'DIFFERENTIAL']),
    isPrimary: z.boolean(),
    status: z.enum(['ACTIVE', 'RESOLVED', 'ENTERED_IN_ERROR']),
    statusReason: optText(300),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' })
  .refine((v) => v.status !== 'ENTERED_IN_ERROR' || (v.statusReason && v.statusReason.length >= 5), { message: 'Give a reason (at least 5 characters)', path: ['statusReason'] });
export type DiagnosisUpdateInput = z.output<typeof diagnosisUpdateSchema>;

export const allergySchema = z.object({
  allergen: text(150).min(2),
  category: z.enum(['DRUG', 'FOOD', 'ENVIRONMENT', 'OTHER']),
  reaction: optText(300),
  severity: z.enum(['MILD', 'MODERATE', 'SEVERE', 'UNKNOWN']).default('UNKNOWN'),
});
export type AllergyInput = z.output<typeof allergySchema>;

export const recordStatusSchema = z
  .object({ status: z.enum(['ACTIVE', 'RESOLVED', 'INACTIVE', 'ENTERED_IN_ERROR']), reason: optText(300) })
  .refine((v) => v.status !== 'ENTERED_IN_ERROR' || (v.reason && v.reason.length >= 5), { message: 'Give a reason (at least 5 characters)', path: ['reason'] });
export type RecordStatusInput = z.output<typeof recordStatusSchema>;

export const medicalHistorySchema = z.object({
  type: z.enum(['CONDITION', 'SURGERY', 'FAMILY', 'SOCIAL', 'MEDICATION']),
  description: text(500).min(2),
  since: optText(50),
});
export type MedicalHistoryInput = z.output<typeof medicalHistorySchema>;

export const clinicalNoteSchema = z.object({ text: text(10000).min(1), addendumToId: uuid.optional() });
export type ClinicalNoteInput = z.output<typeof clinicalNoteSchema>;

export const medicineTimingSchema = z.enum(['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'ANY']);

export const prescriptionItemSchema = z.object({
  medicineName: text(200).min(2),
  strength: optText(50),
  form: optText(50),
  dose: text(100).min(1),
  route: text(50).min(2),
  frequency: text(100).min(1),
  durationDays: z.number().int().min(1).max(3650).optional(),
  quantity: z.number().positive().max(100000).optional(),
  timing: medicineTimingSchema.default('ANY'),
  instructions: optText(500),
  /** Catalogue medicine picked from this hospital's pharmacy stock. */
  medicineId: uuid.optional(),
});
export type PrescriptionItemInput = z.output<typeof prescriptionItemSchema>;

/** Draft prescription: the whole item list is replaced on each save. */
export const prescriptionDraftSchema = z.object({
  items: z.array(prescriptionItemSchema).min(1, 'Add at least one medicine').max(50),
  notes: optText(1000),
});
export type PrescriptionDraftInput = z.output<typeof prescriptionDraftSchema>;

export const prescriptionCancelSchema = z.object({ reason: text(300).min(5, 'Give a reason (at least 5 characters)') });
export type PrescriptionCancelInput = z.output<typeof prescriptionCancelSchema>;

export const followUpSchema = z.object({
  recommendedDate: isoDateSchema,
  notes: optText(500),
});
export type FollowUpInput = z.output<typeof followUpSchema>;

export const followUpBookSchema = z.object({ startAt: z.iso.datetime({ offset: true }) });
export type FollowUpBookInput = z.output<typeof followUpBookSchema>;

export const referralSchema = z
  .object({
    toDepartmentId: uuid.optional(),
    toDoctorStaffId: uuid.optional(),
    externalFacility: optText(200),
    reason: text(1000).min(5),
    urgency: z.enum(['ROUTINE', 'URGENT']).default('ROUTINE'),
  })
  .refine((v) => v.toDepartmentId || v.toDoctorStaffId || v.externalFacility, { message: 'Choose a department, a doctor or an outside facility', path: ['toDepartmentId'] });
export type ReferralInput = z.output<typeof referralSchema>;

export const referralResponseSchema = z.object({
  status: z.enum(['ACCEPTED', 'COMPLETED', 'DECLINED', 'CANCELLED']),
  note: optText(500),
});
export type ReferralResponseInput = z.output<typeof referralResponseSchema>;

/** Break-glass: reading a record outside an established care relationship. Always audited. */
export const clinicalAccessQuerySchema = z.object({
  breakGlassReason: z.string().trim().min(10).max(300).optional(),
});
export type ClinicalAccessQuery = z.output<typeof clinicalAccessQuerySchema>;

export const timelineKinds = ['appointment', 'visit', 'consultation', 'diagnosis', 'vital', 'prescription', 'follow_up', 'referral', 'allergy', 'note', 'lab', 'radiology', 'pharmacy', 'billing', 'admission'] as const;
export const timelineQuerySchema = z.object({
  kinds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(timelineKinds)).optional()),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  allHospitals: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  breakGlassReason: z.string().trim().min(10).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type TimelineQuery = z.output<typeof timelineQuerySchema>;

/** Finalizing checks the items against the patient's active drug allergies; an override needs a reason. */
export const prescriptionFinalizeSchema = z.object({
  overrideAllergyReason: z.string().trim().min(10, 'Explain why it is safe (at least 10 characters)').max(300).optional(),
});
export type PrescriptionFinalizeInput = z.output<typeof prescriptionFinalizeSchema>;

/** Saved PDF copies: all of a patient's at this hospital, or every copy of one record. */
export const documentListQuerySchema = z
  .object({
    patientId: z.string().uuid().optional(),
    sourceId: z.string().uuid().optional(),
    breakGlassReason: z.string().trim().min(10).max(300).optional(),
  })
  .refine((q) => !!q.patientId || !!q.sourceId, { message: 'Give patientId or sourceId' });
export type DocumentListQuery = z.output<typeof documentListQuerySchema>;
