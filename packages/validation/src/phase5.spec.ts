import {
  addInvoiceItemSchema,
  billableServiceSchema,
  billableServiceUpdateSchema,
  closeSessionSchema,
  createInvoiceSchema,
  goodsReceiptSchema,
  invoiceDiscountSchema,
  invoiceQuerySchema,
  medicineSchema,
  medicineUpdateSchema,
  openSessionSchema,
  paymentSchema,
  pharmacyQueueQuerySchema,
  prepareDispensationSchema,
  refundSchema,
  stockAdjustmentSchema,
  stockQuerySchema,
  stockTransferSchema,
  supplierSchema,
} from './index';

const U = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
const V = '7f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e02';
type S = { safeParse: (v: unknown) => { success: boolean } };
const ok = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('medicineSchema', () => {
  const base = { code: 'PCM500', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: 2 };
  it('accepts a medicine and defaults tax and reorder level', () => expect(medicineSchema.parse(base)).toMatchObject({ taxRatePercent: 0, reorderLevel: 0 }));
  it.each([
    ['lower-case code', { ...base, code: 'pcm' }],
    ['no form', { ...base, form: '' }],
    ['tax over 100', { ...base, taxRatePercent: 101 }],
    ['negative price', { ...base, sellingPrice: -1 }],
    ['three decimals', { ...base, sellingPrice: 1.234 }],
    ['fractional reorder level', { ...base, reorderLevel: 2.5 }],
  ])('rejects %s', (_l, v) => bad(medicineSchema, v));
  it('update needs a change', () => {
    bad(medicineUpdateSchema, {});
    ok(medicineUpdateSchema, { isActive: false });
    ok(medicineUpdateSchema, { brandName: null });
  });
});

describe('supplierSchema', () => {
  it('upper-cases and checks the GSTIN', () => {
    expect(supplierSchema.parse({ name: 'Supplier', gstin: '33abcde1234f1z5' }).gstin).toBe('33ABCDE1234F1Z5');
    bad(supplierSchema, { name: 'Supplier', gstin: '33ABC' });
  });
  it('checks the email', () => bad(supplierSchema, { name: 'Supplier', email: 'nope' }));
});

describe('goodsReceiptSchema', () => {
  const line = { medicineId: U, batchNumber: 'b-1', expiryDate: '2028-01-31', quantity: 10, purchasePrice: 1.5 };
  it('upper-cases batch numbers', () => expect(goodsReceiptSchema.parse({ warehouseId: U, supplierId: V, items: [line] }).items[0]!.batchNumber).toBe('B-1'));
  it.each([
    ['no lines', { items: [] }],
    ['zero quantity', { items: [{ ...line, quantity: 0 }] }],
    ['fractional quantity', { items: [{ ...line, quantity: 1.5 }] }],
    ['a bad date', { items: [{ ...line, expiryDate: '31/01/2028' }] }],
    ['an empty batch', { items: [{ ...line, batchNumber: ' ' }] }],
  ])('rejects %s', (_l, v) => bad(goodsReceiptSchema, { warehouseId: U, supplierId: V, ...v }));
});

describe('stock schemas', () => {
  it('adjustment needs a non-zero quantity and a reason', () => {
    ok(stockAdjustmentSchema, { warehouseId: U, batchId: V, quantity: -2, kind: 'DAMAGED', reason: 'Broken bottle' });
    bad(stockAdjustmentSchema, { warehouseId: U, batchId: V, quantity: 0, kind: 'COUNT', reason: 'Physical count' });
    bad(stockAdjustmentSchema, { warehouseId: U, batchId: V, quantity: -2, kind: 'COUNT', reason: 'no' });
    bad(stockAdjustmentSchema, { warehouseId: U, batchId: V, quantity: -2, kind: 'LOST', reason: 'Physical count' });
  });
  it('stock query defaults', () => expect(stockQuerySchema.parse({})).toMatchObject({ filter: 'all', days: 90 }));
  it('stock query limits the window', () => bad(stockQuerySchema, { days: 1000 }));
  it('transfer lists each batch once', () => {
    ok(stockTransferSchema, { fromWarehouseId: U, toWarehouseId: V, items: [{ batchId: U, quantity: 1 }] });
    bad(stockTransferSchema, { fromWarehouseId: U, toWarehouseId: V, items: [{ batchId: U, quantity: 1 }, { batchId: U, quantity: 2 }] });
    bad(stockTransferSchema, { fromWarehouseId: U, toWarehouseId: V, items: [] });
  });
});

describe('pharmacy schemas', () => {
  it('queue defaults to waiting', () => expect(pharmacyQueueQuerySchema.parse({}).status).toBe('waiting'));
  it('prepare needs a medicine for every line being given', () => {
    ok(prepareDispensationSchema, { items: [{ itemId: U, medicineId: V, quantity: 10 }, { itemId: V, quantity: 0 }] });
    bad(prepareDispensationSchema, { items: [{ itemId: U, quantity: 10 }] });
    bad(prepareDispensationSchema, { items: [{ itemId: U, medicineId: V, quantity: 1 }, { itemId: U, medicineId: V, quantity: 1 }] });
    bad(prepareDispensationSchema, { items: [{ itemId: U, medicineId: V, quantity: -1 }] });
  });
});

describe('billing schemas', () => {
  it('service needs a category', () => {
    ok(billableServiceSchema, { code: 'DRESS', name: 'Dressing', category: 'PROCEDURE', price: 150, taxRatePercent: 18 });
    bad(billableServiceSchema, { code: 'DRESS', name: 'Dressing', category: 'SURGERY', price: 150 });
    bad(billableServiceUpdateSchema, {});
  });
  it('invoice defaults to pulling visit charges', () => expect(createInvoiceSchema.parse({ patientId: U }).includeVisitCharges).toBe(true));
  it('line quantity defaults to one', () => expect(addInvoiceItemSchema.parse({ serviceId: U }).quantity).toBe(1));
  it('a discount needs a reason, removing one does not', () => {
    bad(invoiceDiscountSchema, { discount: 50 });
    ok(invoiceDiscountSchema, { discount: 50, reason: 'Senior citizen' });
    ok(invoiceDiscountSchema, { discount: 0 });
  });
  it('invoice query defaults', () => expect(invoiceQuerySchema.parse({})).toMatchObject({ status: 'all', limit: 50 }));
  it.each([
    [{ amount: 100, method: 'CASH', idempotencyKey: 'abcdefgh' }, true],
    [{ amount: 100, method: 'UPI', reference: 'UPI-1', idempotencyKey: 'abcdefgh' }, true],
    [{ amount: 100, method: 'UPI', idempotencyKey: 'abcdefgh' }, false],
    [{ amount: 0, method: 'CASH', idempotencyKey: 'abcdefgh' }, false],
    [{ amount: 100, method: 'CASH', idempotencyKey: 'short' }, false],
    [{ amount: 100, method: 'CASH', idempotencyKey: 'has spaces in it' }, false],
    [{ amount: 10.005, method: 'CASH', idempotencyKey: 'abcdefgh' }, false],
  ])('payment %j → %p', (v, valid) => expect(paymentSchema.safeParse(v).success).toBe(valid));
  it('refund needs a reason', () => {
    ok(refundSchema, { paymentId: U, amount: 10, method: 'CASH', reason: 'Overcharged', idempotencyKey: 'abcdefgh' });
    bad(refundSchema, { paymentId: U, amount: 10, method: 'CASH', reason: 'no', idempotencyKey: 'abcdefgh' });
  });
  it('sessions take non-negative cash', () => {
    ok(openSessionSchema, { openingFloat: 0 });
    bad(openSessionSchema, { openingFloat: -1 });
    bad(closeSessionSchema, {});
  });
});
