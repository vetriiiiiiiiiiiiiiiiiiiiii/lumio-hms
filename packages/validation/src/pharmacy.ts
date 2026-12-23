import { z } from 'zod';
import { isoDateSchema, uuid } from './common';
import { catalogueCodeSchema } from './diagnostics';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const reason = text(300).min(5, 'Give a reason (at least 5 characters)');
const money = z.coerce.number().min(0).max(10_000_000).multipleOf(0.01, 'At most 2 decimal places');
const taxRate = z.coerce.number().min(0).max(100).multipleOf(0.01).default(0);
const qty = z.coerce.number().int('Whole units only').min(1).max(1_000_000);
const bool = z.enum(['true', 'false']).optional().transform((v) => v === 'true');

// ───────────── Catalogue ─────────────

export const medicineSchema = z.object({
  code: catalogueCodeSchema,
  genericName: text(150).min(2),
  brandName: optText(150),
  strength: optText(60),
  form: text(40).min(2),
  unit: text(30).min(1),
  manufacturer: optText(150),
  hsnCode: optText(12),
  sellingPrice: money,
  taxRatePercent: taxRate,
  reorderLevel: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const medicineUpdateSchema = z
  .object({
    genericName: text(150).min(2).optional(),
    brandName: text(150).nullable().optional(),
    strength: text(60).nullable().optional(),
    form: text(40).min(2).optional(),
    unit: text(30).min(1).optional(),
    manufacturer: text(150).nullable().optional(),
    hsnCode: text(12).nullable().optional(),
    sellingPrice: money.optional(),
    taxRatePercent: z.coerce.number().min(0).max(100).multipleOf(0.01).optional(),
    reorderLevel: z.coerce.number().int().min(0).max(1_000_000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });
export const medicineQuerySchema = z.object({ q: optText(80), includeInactive: bool });

export const supplierSchema = z.object({
  name: text(150).min(2),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/, 'GSTIN is 15 letters and digits').optional(),
  phone: optText(20),
  email: z.email().optional(),
});

// ───────────── Stock ─────────────

export const goodsReceiptSchema = z.object({
  warehouseId: uuid,
  supplierId: uuid,
  supplierInvoiceRef: optText(60),
  notes: optText(500),
  items: z
    .array(
      z.object({
        medicineId: uuid,
        batchNumber: z.string().trim().min(1).max(40).toUpperCase(),
        expiryDate: isoDateSchema,
        quantity: qty,
        purchasePrice: money,
        sellingPrice: money.optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const stockAdjustmentSchema = z.object({
  warehouseId: uuid,
  batchId: uuid,
  /** Positive adds stock (found, returned), negative removes it (damaged, count correction). */
  quantity: z.coerce.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'Quantity cannot be zero'),
  kind: z.enum(['COUNT', 'DAMAGED', 'EXPIRED', 'RETURN', 'OTHER']),
  reason,
});

export const stockQuerySchema = z.object({
  warehouseId: uuid.optional(),
  q: optText(80),
  filter: z.enum(['all', 'low', 'expiring', 'expired']).default('all'),
  /** Days ahead for "expiring". */
  days: z.coerce.number().int().min(1).max(365).default(90),
});

export const medicineTraySchema = z.object({
  warehouseId: uuid,
  medicineId: uuid,
  /** For example "Rack A, Tray 3". Empty clears it. */
  location: text(40),
});

export const expiryQuerySchema = z.object({
  /** Days ahead to list; expired stock still on the shelf is always included. */
  days: z.coerce.number().int().min(1).max(365).default(90),
});

export const ledgerQuerySchema = z.object({
  warehouseId: uuid.optional(),
  medicineId: uuid.optional(),
  batchId: uuid.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const stockTransferSchema = z.object({
  fromWarehouseId: uuid,
  toWarehouseId: uuid,
  reason: optText(300),
  items: z
    .array(z.object({ batchId: uuid, quantity: qty }))
    .min(1)
    .max(100)
    .refine((a) => new Set(a.map((i) => i.batchId)).size === a.length, 'Each batch once'),
});
export const transferQuerySchema = z.object({ direction: z.enum(['all', 'out', 'in']).default('all'), status: z.enum(['open', 'REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'CANCELLED', 'all']).default('open') });

// ───────────── Pharmacy ─────────────

export const formularyQuerySchema = z.object({ q: optText(80), inStock: z.enum(['true', 'false']).default('false') });
export type FormularyQuery = z.output<typeof formularyQuerySchema>;
export const pharmacyQueueQuerySchema = z.object({
  status: z.enum(['waiting', 'QUEUED', 'READY', 'DISPENSED', 'CANCELLED', 'all']).default('waiting'),
  q: optText(80),
  date: isoDateSchema.optional(),
});
export const createDispensationSchema = z.object({ prescriptionId: uuid, warehouseId: uuid.optional() });
export const prepareDispensationSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: uuid,
        /** Catalogue medicine to give; omit together with quantity 0 to skip the line. */
        medicineId: uuid.optional(),
        quantity: z.coerce.number().int().min(0).max(100_000),
        note: optText(300),
        /** The pharmacist has checked a recorded allergy that matches this medicine. */
        allergyChecked: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(100)
    .refine((a) => new Set(a.map((i) => i.itemId)).size === a.length, 'Each line once')
    .refine((a) => a.every((i) => i.quantity === 0 || i.medicineId), 'Choose a medicine for every line being given'),
});
/** What the pharmacist confirmed at the counter; kept in the audit log. */
export const dispenseSchema = z.object({ identityChecked: z.boolean().optional(), counselled: z.boolean().optional() });
export const cancelDispensationSchema = z.object({ reason });

export type MedicineInput = z.infer<typeof medicineSchema>;
export type MedicineUpdateInput = z.infer<typeof medicineUpdateSchema>;
export type MedicineQuery = z.infer<typeof medicineQuerySchema>;
export type SupplierInput = z.infer<typeof supplierSchema>;
export type GoodsReceiptInput = z.infer<typeof goodsReceiptSchema>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentSchema>;
export type StockQuery = z.infer<typeof stockQuerySchema>;
export type MedicineTrayInput = z.infer<typeof medicineTraySchema>;
export type ExpiryQuery = z.infer<typeof expiryQuerySchema>;
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;
export type StockTransferInput = z.infer<typeof stockTransferSchema>;
export type TransferQuery = z.infer<typeof transferQuerySchema>;
export type PharmacyQueueQuery = z.infer<typeof pharmacyQueueQuerySchema>;
export type CreateDispensationInput = z.infer<typeof createDispensationSchema>;
export type PrepareDispensationInput = z.infer<typeof prepareDispensationSchema>;
export type DispenseInput = z.infer<typeof dispenseSchema>;
export type CancelDispensationInput = z.infer<typeof cancelDispensationSchema>;
