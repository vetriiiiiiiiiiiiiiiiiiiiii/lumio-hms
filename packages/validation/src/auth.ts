import { z } from 'zod';
import { birthDateSchema, emailSchema, passwordSchema, personNameSchema, phoneSchema } from './common';

export const loginSchema = z.object({
  /** An email address, or (patient accounts) the mobile number the account was registered with. */
  email: z.union([emailSchema, z.string().trim().regex(/^\+?[\d\s-]{10,16}$/, 'Enter your email or mobile number')]),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** Apps send the token in the body; the website sends none and uses its HttpOnly cookie. */
export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });
export type RefreshInput = z.infer<typeof refreshSchema>;

export const mfaCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

/** Recovery codes are shown as xxxxx-xxxxx; spaces, dashes and case are ignored when typed. */
export const recoveryCodeSchema = z
  .string()
  .max(40)
  .transform((v) => v.replace(/[\s-]/g, '').toLowerCase())
  .pipe(z.string().regex(/^[0-9a-hjkmnp-tv-z]{10}$/, 'Enter a recovery code like abcde-12345'));

export const mfaLoginSchema = z
  .object({
    challengeToken: z.string().min(20),
    code: mfaCodeSchema.optional(),
    recoveryCode: recoveryCodeSchema.optional(),
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), { message: 'Enter the 6-digit code or a recovery code', path: ['code'] });
export type MfaLoginInput = z.infer<typeof mfaLoginSchema>;

export const mfaEnableSchema = z.object({ code: mfaCodeSchema });

// ── Passkeys (WebAuthn), a second sign-in step next to the authenticator app ──
/** A WebAuthn credential response from the browser; checked in full by the server's WebAuthn library. */
const webauthnResponseSchema = z.object({ id: z.string().min(1).max(1024), rawId: z.string().min(1).max(1024), type: z.literal('public-key') }).passthrough();
export const passkeyRegisterStartSchema = z.object({ code: mfaCodeSchema });
export const passkeyLinkSchema = z.object({ token: z.string().min(20).max(200) });
export const passkeyLinkRegisterSchema = z.object({ token: z.string().min(20).max(200), name: z.string().trim().min(1).max(60), response: webauthnResponseSchema });
export const passkeyLinkApproveSchema = z.object({ token: z.string().min(20).max(200), response: webauthnResponseSchema });
export const passkeySignInSchema = z.object({ challengeToken: z.string().min(20) });
export const passkeySignInVerifySchema = z.object({ challengeToken: z.string().min(20), response: webauthnResponseSchema });
export const onlinePaymentConfirmSchema = z.object({
  orderId: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/),
  paymentId: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export const onlinePaymentListQuerySchema = z.object({ status: z.enum(['CREATED', 'PAID', 'FAILED', 'NEEDS_REVIEW']).optional() });
export const passkeyAppPollSchema = z.object({ requestId: z.uuid(), pollSecret: z.string().min(20).max(200) });
export const mfaDisableSchema = z.object({ code: mfaCodeSchema, password: z.string().min(1).max(128) });
/** New recovery codes need a current authenticator code (proves the person still has the device). */
export const mfaRecoveryRegenerateSchema = z.object({ code: mfaCodeSchema });
/** Admin-assisted reset when someone lost their phone and their recovery codes. */
export const mfaResetSchema = z.object({ reason: z.string().trim().min(10, 'Say why (at least 10 characters), for the audit log').max(500) });
export type MfaResetInput = z.output<typeof mfaResetSchema>;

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

/** A staff or platform account adds a patient profile to itself (one email for both). */
export const addPatientProfileSchema = z.object({
  /** The account's current password, to confirm it is really the owner. */
  password: z.string().min(1).max(200),
  phone: phoneSchema,
  dateOfBirth: birthDateSchema,
  acceptTerms: z.literal(true, { message: 'You must accept the terms and privacy notice' }),
});
export type AddPatientProfileInput = z.infer<typeof addPatientProfileSchema>;
