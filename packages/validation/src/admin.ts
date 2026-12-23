import { z } from 'zod';
import { emailSchema, isoDateSchema, phoneSchema, uuid } from './common';

const optText = (max: number) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

// ───────────── Hospital dashboard ─────────────

type Range = { from?: string; to?: string };
const ordered = (v: Range) => !v.from || !v.to || v.from <= v.to;
const notTooLong = (v: Range) => !v.from || !v.to || (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 366;

/** Date range for reports, inclusive, in the hospital's local days. At most 366 days. */
export const reportRangeSchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    departmentId: uuid.optional(),
  })
  .refine(ordered, { message: 'from must be on or before to', path: ['from'] })
  .refine(notTooLong, { message: 'Choose a range of at most 366 days', path: ['to'] });

export const staffActivitySchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
  })
  .refine(ordered, { message: 'from must be on or before to', path: ['from'] })
  .refine(notTooLong, { message: 'Choose a range of at most 366 days', path: ['to'] });

// ───────────── Hospital settings ─────────────

/** What a hospital admin may change about their hospital. Status is platform-only. */
export const updateHospitalSettingsSchema = z
  .object({
    name: z.string().trim().min(2).max(200).optional(),
    legalName: optText(200).nullable(),
    phone: phoneSchema.nullable().optional(),
    email: emailSchema.nullable().optional(),
    addressLine1: optText(200).nullable(),
    addressLine2: optText(200).nullable(),
    city: optText(100).nullable(),
    state: optText(100).nullable(),
    postalCode: optText(12).nullable(),
    /** Shown on printed documents. */
    registrationNumber: optText(80).nullable(),
    documentFooter: optText(300).nullable(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

// ───────────── Support access ─────────────

export const supportAccessRequestSchema = z.object({
  hospitalId: uuid,
  reason: z.string().trim().min(10).max(500),
  permissions: z.array(z.string().min(3).max(80)).min(1).max(20),
  durationMinutes: z.number().int().min(15).max(480),
});

export const supportAccessApproveSchema = z.object({
  /** Optional narrowing of what was requested. */
  permissions: z.array(z.string().min(3).max(80)).min(1).max(20).optional(),
  durationMinutes: z.number().int().min(15).max(480).optional(),
});

export const supportAccessDecisionSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export const supportAccessListSchema = z.object({
  status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'REVOKED', 'EXPIRED', 'ACTIVE']).optional(),
});

// ───────────── Platform ─────────────

export const platformErrorsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  source: optText(60),
});

/** Super admin check that email works: sends one fixed message, never patient data. */
export const emailTestSchema = z.object({ to: emailSchema });

export const platformUserStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED']),
  reason: z.string().trim().min(3).max(500),
});
