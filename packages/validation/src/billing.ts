import { z } from 'zod';
import { isoDateSchema, uuid } from './common';
import { catalogueCodeSchema } from './diagnostics';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const reason = text(300).min(5, 'Give a reason (at least 5 characters)');
const money = z.coerce.number().min(0).max(10_000_000).multipleOf(0.01, 'At most 2 decimal places');
const positiveMoney = money.refine((n) => n > 0, 'Must be more than zero');
const bool = z.enum(['true', 'false']).optional().transform((v) => v === 'true');

export const billableCategories = ['CONSULTATION', 'LAB', 'RADIOLOGY', 'PHARMACY', 'PROCEDURE', 'ROOM', 'OTHER'] as const;
export const paymentMethods = ['CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'OTHER'] as const;
export const paymentMethodSchema = z.enum(paymentMethods);

export const billableServiceSchema = z.object({
  code: catalogueCodeSchema,
  name: text(150).min(2),
  category: z.enum(billableCategories),
  price: money,
  taxRatePercent: z.coerce.number().min(0).max(100).multipleOf(0.01).default(0),
});
export const billableServiceUpdateSchema = z
  .object({
    name: text(150).min(2).optional(),
    price: money.optional(),
    taxRatePercent: z.coerce.number().min(0).max(100).multipleOf(0.01).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });
export const billableServiceQuerySchema = z.object({ q: optText(80), includeInactive: bool });

export const createInvoiceSchema = z.object({
  patientId: uuid,
  visitId: uuid.optional(),
  /** Pull every unbilled consultation, test, scan and dispensed medicine of the visit. */
  includeVisitCharges: z.boolean().default(true),
  notes: optText(500),
});
export const addInvoiceItemSchema = z.object({
  serviceId: uuid,
  quantity: z.coerce.number().min(0.01).max(10_000).multipleOf(0.01).default(1),
});
export const invoiceDiscountSchema = z.object({ discount: money, reason: optText(300) }).refine((v) => v.discount === 0 || (v.reason && v.reason.length >= 5), {
  message: 'Give a reason for the discount (at least 5 characters)',
  path: ['reason'],
});
export const invoiceQuerySchema = z.object({
  status: z.enum(['DRAFT', 'FINALIZED', 'CANCELLED', 'unpaid', 'all']).default('all'),
  q: optText(80),
  patientId: uuid.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const cancelInvoiceSchema = z.object({ reason });

export const paymentSchema = z
  .object({
    amount: positiveMoney,
    method: paymentMethodSchema,
    reference: optText(80),
    /** Client-generated; a retried request with the same key returns the first result. */
    idempotencyKey: z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9_-]+$/),
  })
  .refine((v) => v.method === 'CASH' || (v.reference && v.reference.length >= 3), { message: 'Enter the card/UPI/transfer reference', path: ['reference'] });

export const refundSchema = z
  .object({
    paymentId: uuid,
    amount: positiveMoney,
    method: paymentMethodSchema,
    reason,
    idempotencyKey: z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9_-]+$/),
  });

export const openSessionSchema = z.object({ openingFloat: money });
export const closeSessionSchema = z.object({ countedCash: money, notes: optText(500) });
export const dailyReportQuerySchema = z.object({ date: isoDateSchema.optional() });

export type BillableServiceInput = z.infer<typeof billableServiceSchema>;
export type BillableServiceUpdateInput = z.infer<typeof billableServiceUpdateSchema>;
export type BillableServiceQuery = z.infer<typeof billableServiceQuerySchema>;
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type AddInvoiceItemInput = z.infer<typeof addInvoiceItemSchema>;
export type InvoiceDiscountInput = z.infer<typeof invoiceDiscountSchema>;
export type InvoiceQuery = z.infer<typeof invoiceQuerySchema>;
export type CancelInvoiceInput = z.infer<typeof cancelInvoiceSchema>;
export type PaymentInput = z.infer<typeof paymentSchema>;
export type RefundInput = z.infer<typeof refundSchema>;
export type OpenSessionInput = z.infer<typeof openSessionSchema>;
export type CloseSessionInput = z.infer<typeof closeSessionSchema>;
export type DailyReportQuery = z.infer<typeof dailyReportQuerySchema>;
