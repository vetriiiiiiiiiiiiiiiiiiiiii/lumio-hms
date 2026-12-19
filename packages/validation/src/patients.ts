import { z } from 'zod';
import { birthDateSchema, emailSchema, isoDateSchema, personNameSchema, phoneSchema, uuid } from './common';

export const genderSchema = z.enum(['FEMALE', 'MALE', 'OTHER', 'UNDISCLOSED']);
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

/** Staff-side registration (reception desk, phone booking, walk-in). */
export const staffPatientRegistrationSchema = z.object({
  fullName: personNameSchema,
  dateOfBirth: birthDateSchema,
  gender: genderSchema.optional(),
  phone: phoneSchema,
  email: emailSchema.optional(),
  source: z.enum(['RECEPTION', 'PHONE']).default('RECEPTION'),
  addressLine1: optionalText(200),
  city: optionalText(100),
  state: optionalText(100),
  postalCode: optionalText(12),
  emergencyContactName: optionalText(150),
  emergencyContactPhone: phoneSchema.optional(),
  emergencyContactRelationship: optionalText(50),
  preferredLanguage: z.enum(['en', 'ta']).optional(),
  /** Set after the user has reviewed the possible duplicates the API returned. */
  acknowledgePossibleDuplicates: z.boolean().default(false),
  /** Consent to the registration terms, confirmed verbally or on paper by the patient. */
  consentConfirmed: z.literal(true, { message: 'Confirm the patient agreed to the registration terms' }),
});
export type StaffPatientRegistrationInput = z.output<typeof staffPatientRegistrationSchema>;

export const patientUpdateSchema = z
  .object({
    fullName: personNameSchema,
    dateOfBirth: birthDateSchema,
    gender: genderSchema.nullable(),
    addressLine1: z.string().trim().max(200).nullable(),
    city: z.string().trim().max(100).nullable(),
    state: z.string().trim().max(100).nullable(),
    postalCode: z.string().trim().max(12).nullable(),
    preferredLanguage: z.enum(['en', 'ta']).nullable(),
    reason: z.string().trim().min(3).max(300),
  })
  .partial()
  .required({ reason: true })
  .refine((v) => Object.keys(v).length > 1, { message: 'Change at least one field' });
export type PatientUpdateInput = z.output<typeof patientUpdateSchema>;

export const patientSearchSchema = z.object({
  q: z.string().trim().min(2, 'Type at least 2 characters').max(100),
  dateOfBirth: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type PatientSearchInput = z.output<typeof patientSearchSchema>;

export const duplicateCheckSchema = z.object({
  fullName: personNameSchema,
  dateOfBirth: birthDateSchema,
  phone: phoneSchema.optional(),
  email: emailSchema.optional(),
});
export type DuplicateCheckInput = z.output<typeof duplicateCheckSchema>;

export const mergeRequestSchema = z
  .object({ survivingPatientId: uuid, mergedPatientId: uuid, reason: z.string().trim().min(10).max(500) })
  .refine((v) => v.survivingPatientId !== v.mergedPatientId, { message: 'Choose two different patients', path: ['mergedPatientId'] });
export type MergeRequestInput = z.output<typeof mergeRequestSchema>;

export const mergeDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(500).optional(),
});
export type MergeDecisionInput = z.output<typeof mergeDecisionSchema>;
