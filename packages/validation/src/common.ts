import { z } from 'zod';

export const uuid = z.uuid();

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }).max(254));

/** 12–128 characters. Length beats composition rules (NIST SP 800-63B). */
export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[\d\s-]{8,20}$/, 'Enter a valid phone number');

export const personNameSchema = z.string().trim().min(1).max(150);

export const isoDateSchema = z.iso.date();

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PaginationInput = z.infer<typeof paginationSchema>;

/** Short uppercase codes used for hospitals, departments etc. */
export const codeSchema = z
  .string()
  .trim()
  .min(2)
  .max(20)
  .regex(/^[A-Z0-9_-]+$/, 'Use uppercase letters, digits, - or _');
