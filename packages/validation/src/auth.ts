import { z } from 'zod';
import { birthDateSchema, emailSchema, passwordSchema, personNameSchema, phoneSchema } from './common';

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });
export type RefreshInput = z.infer<typeof refreshSchema>;

export const mfaCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

export const mfaLoginSchema = z.object({
  challengeToken: z.string().min(20),
  code: mfaCodeSchema,
});
export type MfaLoginInput = z.infer<typeof mfaLoginSchema>;

export const mfaEnableSchema = z.object({ code: mfaCodeSchema });
export const mfaDisableSchema = z.object({ code: mfaCodeSchema, password: z.string().min(1).max(128) });

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  newPassword: passwordSchema,
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
export const verifyEmailSchema = z.object({ token: z.string().min(20).max(200) });

/** Patient portal self-registration: only what is needed to create an identity. */
export const patientRegistrationSchema = z.object({
  fullName: personNameSchema,
  email: emailSchema,
  phone: phoneSchema,
  dateOfBirth: birthDateSchema,
  password: passwordSchema,
  acceptTerms: z.literal(true, { message: 'You must accept the terms and privacy notice' }),
});
export type PatientRegistrationInput = z.infer<typeof patientRegistrationSchema>;
