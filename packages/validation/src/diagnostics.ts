import { z } from 'zod';
import { isoDateSchema, uuid } from './common';
import { genderSchema } from './patients';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const reason = text(300).min(5, 'Give a reason (at least 5 characters)');
const money = z.coerce.number().min(0).max(10_000_000).multipleOf(0.01, 'At most 2 decimal places');
const limit = z.coerce.number().finite();
/** Catalogue codes (e.g. K, CBC, XR-CHEST): 1–20 uppercase letters, digits, - or _. */
export const catalogueCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Z0-9_-]+$/, 'Use uppercase letters, digits, - or _');
const codeSchema = catalogueCodeSchema;
const bool = z.enum(['true', 'false']).optional().transform((v) => v === 'true');

export const priorities = ['ROUTINE', 'URGENT', 'STAT'] as const;
export const prioritySchema = z.enum(priorities);
export const modalities = ['XRAY', 'ULTRASOUND', 'CT', 'MRI', 'MAMMOGRAPHY', 'FLUOROSCOPY', 'OTHER'] as const;
export const modalitySchema = z.enum(modalities);

// ───────────── Lab catalogue ─────────────

export const referenceRangeSchema = z
  .object({
    sex: genderSchema.nullable().optional(),
    ageMinYears: z.number().int().min(0).max(130).nullable().optional(),
    ageMaxYears: z.number().int().min(1).max(150).nullable().optional(),
    low: limit.nullable().optional(),
    high: limit.nullable().optional(),
    criticalLow: limit.nullable().optional(),
    criticalHigh: limit.nullable().optional(),
    text: optText(200),
  })
  .refine((r) => r.low == null || r.high == null || r.low <= r.high, { message: 'Low must not be above high', path: ['high'] })
  .refine((r) => r.criticalLow == null || r.low == null || r.criticalLow <= r.low, { message: 'Critical low must be at or below low', path: ['criticalLow'] })
  .refine((r) => r.criticalHigh == null || r.high == null || r.criticalHigh >= r.high, { message: 'Critical high must be at or above high', path: ['criticalHigh'] })
  .refine((r) => r.ageMinYears == null || r.ageMaxYears == null || r.ageMinYears < r.ageMaxYears, { message: 'Age range is empty', path: ['ageMaxYears'] });

export const labParameterSchema = z
  .object({
    code: codeSchema,
    name: text(120).min(1),
    unit: optText(30),
    valueType: z.enum(['NUMERIC', 'TEXT', 'OPTION']).default('NUMERIC'),
    options: z.array(text(60).min(1)).max(20).default([]),
    normalOptions: z.array(text(60).min(1)).max(20).default([]),
    decimals: z.number().int().min(0).max(4).default(1),
    ranges: z.array(referenceRangeSchema).max(12).default([]),
  })
  .refine((p) => (p.valueType === 'OPTION') === p.options.length > 0, { message: 'Options are required for (and only for) option parameters', path: ['options'] })
  .refine((p) => p.normalOptions.every((o) => p.options.includes(o)), { message: 'Normal options must be among the options', path: ['normalOptions'] })
  .refine((p) => p.valueType === 'NUMERIC' || p.ranges.every((r) => r.low == null && r.high == null && r.criticalLow == null && r.criticalHigh == null), {
    message: 'Numeric limits apply only to numeric parameters',
    path: ['ranges'],
  });

export const labTestSchema = z
  .object({
    code: codeSchema,
    name: text(150).min(2),
    category: text(80).min(2),
    specimenType: text(60).min(2),
    price: money,
    turnaroundHours: z.number().int().min(1).max(24 * 30).default(24),
    instructions: optText(1000),
    parameters: z.array(labParameterSchema).min(1, 'Add at least one parameter').max(60),
  })
  .refine((t) => new Set(t.parameters.map((p) => p.code)).size === t.parameters.length, { message: 'Parameter codes must be unique', path: ['parameters'] });

export const labTestUpdateSchema = z
  .object({
    name: text(150).min(2).optional(),
    category: text(80).min(2).optional(),
    specimenType: text(60).min(2).optional(),
    price: money.optional(),
    turnaroundHours: z.number().int().min(1).max(24 * 30).optional(),
    instructions: text(1000).nullable().optional(),
    isActive: z.boolean().optional(),
    /** Replaces the parameter list. Existing results keep their own unit and range snapshots. */
    parameters: z.array(labParameterSchema).min(1).max(60).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change')
  .refine((t) => !t.parameters || new Set(t.parameters.map((p) => p.code)).size === t.parameters.length, { message: 'Parameter codes must be unique', path: ['parameters'] });

export const labPackageSchema = z.object({
  code: codeSchema,
  name: text(150).min(2),
  price: money,
  testIds: z.array(uuid).min(2, 'A package has at least two tests').max(40),
});
export const labPackageUpdateSchema = z
  .object({ name: text(150).min(2).optional(), price: money.optional(), testIds: z.array(uuid).min(2).max(40).optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const catalogueQuerySchema = z.object({ includeInactive: bool, q: optText(80) });

// ───────────── Lab orders and workflow ─────────────

export const labOrderSchema = z
  .object({
    testIds: z.array(uuid).max(40).default([]),
    packageIds: z.array(uuid).max(10).default([]),
    priority: prioritySchema.default('ROUTINE'),
    clinicalNotes: optText(1000),
  })
  .refine((o) => o.testIds.length + o.packageIds.length > 0, 'Choose at least one test or package');

export const labWorklistQuerySchema = z.object({
  stage: z.enum(['collect', 'receive', 'enter', 'verify', 'release', 'done', 'all']).default('all'),
  date: isoDateSchema.optional(),
  q: optText(80),
});

export const collectSampleSchema = z.object({
  itemIds: z.array(uuid).min(1).max(40),
  specimenType: text(60).min(2),
});
export const rejectSampleSchema = z.object({ reason });

export const labResultValueSchema = z.object({
  parameterId: uuid,
  value: text(200).min(1, 'Enter a value'),
  comment: optText(300),
  /** For TEXT parameters only: mark the value abnormal. */
  abnormal: z.boolean().optional(),
});
export const labResultEntrySchema = z.object({
  results: z.array(labResultValueSchema).min(1).max(60),
  /** Submit for verification (all parameters must have a value). */
  submit: z.boolean().default(false),
});
export const labVerifySchema = z.object({ comment: optText(500), release: z.boolean().default(false) });
export const labSendBackSchema = z.object({ reason });
export const correctionSchema = z.object({ reason });
export const investigationCancelSchema = z.object({ reason });
export const acknowledgeSchema = z.object({ note: optText(500) });

// ───────────── Radiology ─────────────

export const radiologyServiceSchema = z.object({
  code: codeSchema,
  name: text(150).min(2),
  modality: modalitySchema,
  bodyPart: optText(80),
  price: money,
  durationMinutes: z.number().int().min(5).max(480).default(15),
  preparationInstructions: optText(2000),
});
export const radiologyServiceUpdateSchema = z
  .object({
    name: text(150).min(2).optional(),
    bodyPart: text(80).nullable().optional(),
    price: money.optional(),
    durationMinutes: z.number().int().min(5).max(480).optional(),
    preparationInstructions: text(2000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const radiologyOrderSchema = z.object({
  serviceIds: z.array(uuid).min(1, 'Choose at least one examination').max(10),
  priority: prioritySchema.default('ROUTINE'),
  clinicalIndication: text(1000).min(3, 'Give the clinical indication'),
});

export const radiologyWorklistQuerySchema = z.object({
  status: z.enum(['ORDERED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'REPORTED', 'VERIFIED', 'CANCELLED', 'open']).default('open'),
  modality: modalitySchema.optional(),
  date: isoDateSchema.optional(),
});

export const radiologyScheduleSchema = z.object({
  scheduledAt: z.iso.datetime({ offset: true }),
  technicianStaffId: uuid.optional(),
  radiologistStaffId: uuid.optional(),
  /** Urgent and STAT examinations may be fitted into an occupied slot with a reason. */
  overrideReason: optText(300),
});
export const radiologyPrioritySchema = z.object({ priority: prioritySchema, reason });
export const radiologyStartSchema = z.object({ technicianStaffId: uuid.optional() });
export const radiologyReportSchema = z
  .object({
    findings: text(20000).optional(),
    impression: text(5000).optional(),
    submit: z.boolean().default(false),
  })
  .refine((r) => !r.submit || (r.impression && r.impression.length > 0), { message: 'An impression is required to submit', path: ['impression'] });

export type ReferenceRangeInput = z.infer<typeof referenceRangeSchema>;
export type LabParameterInput = z.infer<typeof labParameterSchema>;
export type LabTestInput = z.infer<typeof labTestSchema>;
export type LabTestUpdateInput = z.infer<typeof labTestUpdateSchema>;
export type LabPackageInput = z.infer<typeof labPackageSchema>;
export type LabPackageUpdateInput = z.infer<typeof labPackageUpdateSchema>;
export type CatalogueQuery = z.infer<typeof catalogueQuerySchema>;
export type LabOrderInput = z.infer<typeof labOrderSchema>;
export type LabWorklistQuery = z.infer<typeof labWorklistQuerySchema>;
export type CollectSampleInput = z.infer<typeof collectSampleSchema>;
export type RejectSampleInput = z.infer<typeof rejectSampleSchema>;
export type LabResultEntryInput = z.infer<typeof labResultEntrySchema>;
export type LabVerifyInput = z.infer<typeof labVerifySchema>;
export type LabSendBackInput = z.infer<typeof labSendBackSchema>;
export type CorrectionInput = z.infer<typeof correctionSchema>;
export type InvestigationCancelInput = z.infer<typeof investigationCancelSchema>;
export type AcknowledgeInput = z.infer<typeof acknowledgeSchema>;
export type RadiologyServiceInput = z.infer<typeof radiologyServiceSchema>;
export type RadiologyServiceUpdateInput = z.infer<typeof radiologyServiceUpdateSchema>;
export type RadiologyOrderInput = z.infer<typeof radiologyOrderSchema>;
export type RadiologyWorklistQuery = z.infer<typeof radiologyWorklistQuerySchema>;
export type RadiologyScheduleInput = z.infer<typeof radiologyScheduleSchema>;
export type RadiologyPriorityInput = z.infer<typeof radiologyPrioritySchema>;
export type RadiologyStartInput = z.infer<typeof radiologyStartSchema>;
export type RadiologyReportInput = z.infer<typeof radiologyReportSchema>;
