import { z } from 'zod';
import { uuid } from './common';
import { catalogueCodeSchema } from './diagnostics';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const reason = text(300).min(5, 'Give a reason (at least 5 characters)');
const money = z.coerce.number().min(0).max(10_000_000).multipleOf(0.01, 'At most 2 decimal places');
const bool = z.enum(['true', 'false']).optional().transform((v) => v === 'true');
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max).optional();

export const wardTypes = ['GENERAL', 'SEMI_PRIVATE', 'PRIVATE', 'ICU', 'HDU', 'NICU', 'MATERNITY', 'ISOLATION', 'OTHER'] as const;
export const bedStatuses = ['AVAILABLE', 'OCCUPIED', 'CLEANING', 'MAINTENANCE'] as const;

// ───────────── Wards and beds ─────────────

export const wardSchema = z.object({
  code: catalogueCodeSchema,
  name: text(120).min(2),
  type: z.enum(wardTypes).default('GENERAL'),
  floor: optText(40),
  dailyRate: money,
});
export const wardUpdateSchema = z
  .object({ name: text(120).min(2).optional(), type: z.enum(wardTypes).optional(), floor: text(40).nullable().optional(), dailyRate: money.optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export const bedsCreateSchema = z.object({
  /** Bed codes to add, e.g. ["A1","A2"]. */
  codes: z.array(catalogueCodeSchema).min(1).max(100).refine((a) => new Set(a).size === a.length, 'Each bed code once'),
});
/** Manual status changes. OCCUPIED is only ever set by admitting or transferring. */
export const bedStatusSchema = z.object({ status: z.enum(['AVAILABLE', 'CLEANING', 'MAINTENANCE']), isActive: z.boolean().optional() });
export const bedBoardQuerySchema = z.object({ wardId: uuid.optional(), includeInactive: bool });

// ───────────── Admissions ─────────────

export const admissionStatuses = ['REQUESTED', 'ADMITTED', 'DISCHARGE_APPROVED', 'DISCHARGED', 'CANCELLED'] as const;

export const admissionRequestSchema = z.object({
  patientId: uuid,
  attendingDoctorStaffId: uuid.optional(),
  departmentId: uuid.optional(),
  sourceVisitId: uuid.optional(),
  reason: text(500).min(3, 'Give the reason for admission'),
  provisionalDiagnosis: optText(500),
});
export const admitSchema = z.object({ bedId: uuid });
export const transferBedSchema = z.object({ bedId: uuid, reason: reason });
export const cancelAdmissionSchema = z.object({ reason });
export const admissionQuerySchema = z.object({
  status: z.enum([...admissionStatuses, 'current', 'all']).default('current'),
  q: optText(80),
  wardId: uuid.optional(),
  mine: bool,
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

// ───────────── Nursing ─────────────

export const assignNurseSchema = z.object({ nurseStaffId: uuid.optional() });
/** Made by the app for each entry, so a save sent again after a lost connection is stored once. */
const clientId = uuid.optional();

export const observationSchema = z
  .object({
    clientId,
    recordedAt: z.iso.datetime({ offset: true }).optional(),
    temperatureC: z.coerce.number().min(25).max(45).multipleOf(0.1).optional(),
    pulse: int(0, 300),
    respiratoryRate: int(0, 100),
    systolic: int(0, 300),
    diastolic: int(0, 250),
    spo2: int(0, 100),
    painScore: int(0, 10),
    consciousness: z.enum(['ALERT', 'VOICE', 'PAIN', 'UNRESPONSIVE', 'CONFUSED']).optional(),
    intakeMl: int(0, 20000),
    outputMl: int(0, 20000),
    note: optText(1000),
  })
  .refine((v) => Object.entries(v).some(([k, x]) => k !== 'recordedAt' && k !== 'clientId' && x !== undefined), 'Record at least one observation')
  .refine((v) => (v.systolic === undefined) === (v.diastolic === undefined), { message: 'Give both systolic and diastolic', path: ['diastolic'] });
export const nursingNoteSchema = z.object({
  clientId,
  kind: z.enum(['NOTE', 'HANDOVER']).default('NOTE'),
  text: text(4000).min(3),
  /** When it was written, if that was earlier than now (saved offline and synced later). */
  writtenAt: z.iso.datetime({ offset: true }).optional(),
});

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');
export const medicationOrderSchema = z
  .object({
    medicineName: text(150).min(2),
    strength: optText(60),
    dose: text(80).min(1),
    route: text(40).min(2),
    frequency: text(80).min(2),
    scheduleTimes: z.array(clock).max(12).default([]).refine((a) => new Set(a).size === a.length, 'Each time once'),
    asNeeded: z.boolean().default(false),
    instructions: optText(500),
  })
  .refine((v) => v.asNeeded || v.scheduleTimes.length > 0, { message: 'Give the dose times, or mark it as needed', path: ['scheduleTimes'] });
export const stopMedicationSchema = z.object({ reason: text(300).min(3) });
export const administrationSchema = z
  .object({
    clientId,
    orderId: uuid,
    /** The due dose (ISO time from the chart); leave out for an as-needed dose. */
    scheduledFor: z.iso.datetime({ offset: true }).optional(),
    status: z.enum(['ADMINISTERED', 'WITHHELD', 'MISSED']),
    administeredAt: z.iso.datetime({ offset: true }).optional(),
    reason: optText(300),
  })
  .refine((v) => v.status === 'ADMINISTERED' || (v.reason && v.reason.length >= 3), { message: 'Give the reason the dose was not given', path: ['reason'] });
export const marQuerySchema = z.object({ date: z.iso.date().optional() });

// ───────────── Discharge ─────────────

export const dischargeSummarySchema = z.object({
  finalDiagnosis: text(2000).min(3),
  courseInHospital: text(8000).min(3),
  conditionAtDischarge: text(1000).min(3),
  dischargeMedications: optText(4000),
  followUpInstructions: optText(2000),
});
export const finalizeDischargeSummarySchema = z.object({ releasedToPatient: z.boolean().default(true) });

export type WardInput = z.infer<typeof wardSchema>;
export type WardUpdateInput = z.infer<typeof wardUpdateSchema>;
export type BedsCreateInput = z.infer<typeof bedsCreateSchema>;
export type BedStatusInput = z.infer<typeof bedStatusSchema>;
export type BedBoardQuery = z.infer<typeof bedBoardQuerySchema>;
export type AdmissionRequestInput = z.infer<typeof admissionRequestSchema>;
export type AdmitInput = z.infer<typeof admitSchema>;
export type TransferBedInput = z.infer<typeof transferBedSchema>;
export type AdmissionQuery = z.infer<typeof admissionQuerySchema>;
export type AssignNurseInput = z.infer<typeof assignNurseSchema>;
export type ObservationInput = z.infer<typeof observationSchema>;
export type NursingNoteInput = z.infer<typeof nursingNoteSchema>;
export type MedicationOrderInput = z.infer<typeof medicationOrderSchema>;
export type AdministrationInput = z.infer<typeof administrationSchema>;
export type DischargeSummaryInput = z.infer<typeof dischargeSummarySchema>;
