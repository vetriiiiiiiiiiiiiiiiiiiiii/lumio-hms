import { z } from 'zod';
import { phoneSchema } from './common';

/**
 * What a new patient is asked about their health. These are the patient's own answers, not a
 * clinician's record: they are shown to clinicians as "told by the patient", and reported allergies
 * count in every allergy check until a doctor records or rules them out.
 */
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export const HEALTH_CONDITIONS = {
  DIABETES: 'Diabetes (sugar)',
  HYPERTENSION: 'High blood pressure',
  HEART_DISEASE: 'Heart disease',
  ASTHMA: 'Asthma or breathing problems',
  THYROID: 'Thyroid problem',
  KIDNEY_DISEASE: 'Kidney disease',
  LIVER_DISEASE: 'Liver disease',
  EPILEPSY: 'Epilepsy (fits)',
  STROKE: 'Stroke',
  CANCER: 'Cancer',
  TUBERCULOSIS: 'Tuberculosis (TB)',
  BLEEDING_DISORDER: 'Bleeding problem',
} as const;
export type HealthCondition = keyof typeof HEALTH_CONDITIONS;
export const COMMON_ALLERGIES = ['Penicillin', 'Sulfa', 'Aspirin', 'Ibuprofen', 'Paracetamol', 'Dust', 'Peanuts', 'Eggs', 'Milk', 'Seafood', 'Latex'] as const;

const text = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
const yesNo = z.enum(['YES', 'NO', 'UNKNOWN']);

const answers = z.object({
  bloodGroup: z.enum(BLOOD_GROUPS).optional(),
  hasAllergies: yesNo.optional(),
  allergies: z.array(z.string().trim().min(2, 'Enter the allergy name').max(100)).max(20).default([]),
  conditions: z.array(z.enum(Object.keys(HEALTH_CONDITIONS) as [HealthCondition, ...HealthCondition[]])).max(20).default([]).transform((v) => [...new Set(v)]),
  otherConditions: text(500),
  currentMedicines: text(1000),
  pastSurgeries: text(1000),
  familyHistory: text(500),
  pregnant: yesNo.optional(),
  tobacco: z.enum(['NEVER', 'FORMER', 'CURRENT']).optional(),
  alcohol: z.enum(['NEVER', 'OCCASIONAL', 'REGULAR']).optional(),
});
const allergyRule = (v: { hasAllergies?: string; allergies: string[] }, ctx: z.RefinementCtx) => {
  if (v.hasAllergies === 'YES' && v.allergies.length === 0) ctx.addIssue({ code: 'custom', path: ['allergies'], message: 'Say what the allergy is, or choose “Not sure”' });
  if (v.hasAllergies !== 'YES' && v.allergies.length > 0) ctx.addIssue({ code: 'custom', path: ['hasAllergies'], message: 'Choose “Yes” to list allergies' });
};
export const healthAnswersSchema = answers.superRefine(allergyRule);
export type HealthAnswers = z.output<typeof healthAnswersSchema>;

/** The patient's own form also completes the details that sign-up leaves out. */
export const portalHealthSchema = answers
  .extend({
    gender: z.enum(['FEMALE', 'MALE', 'OTHER', 'UNDISCLOSED']).optional(),
    addressLine1: text(200),
    city: text(100),
    state: text(100),
    postalCode: text(12),
    emergencyContactName: text(150),
    emergencyContactPhone: phoneSchema.optional(),
    emergencyContactRelationship: text(50),
  })
  .superRefine(allergyRule)
  .refine((v) => Boolean(v.emergencyContactName) === Boolean(v.emergencyContactPhone), { message: 'Enter both the name and the phone number', path: ['emergencyContactPhone'] });
export type PortalHealthInput = z.output<typeof portalHealthSchema>;
