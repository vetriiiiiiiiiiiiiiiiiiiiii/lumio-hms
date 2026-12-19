import type { BillableCategory, PrismaClient } from '@prisma/client';

/**
 * DEMO pharmacy and service catalogue. Prices and GST rates are placeholders for demonstration:
 * every hospital must set its own before use. Opening stock is recorded as a real goods receipt
 * with ledger rows, so the reconciliation check holds from the first day.
 */
const MEDICINES = [
  { code: 'PCM500', genericName: 'Paracetamol', brandName: 'Dolo', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2, taxRatePercent: 12, reorderLevel: 200 },
  { code: 'PCM650', genericName: 'Paracetamol', brandName: 'Dolo', strength: '650 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 3, taxRatePercent: 12, reorderLevel: 200 },
  { code: 'AMOX500', genericName: 'Amoxicillin', strength: '500 mg', form: 'Capsule', unit: 'capsule', sellingPrice: 8, taxRatePercent: 12, reorderLevel: 100 },
  { code: 'AZI500', genericName: 'Azithromycin', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 24, taxRatePercent: 12, reorderLevel: 50 },
  { code: 'AMLO5', genericName: 'Amlodipine', strength: '5 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 3.5, taxRatePercent: 12, reorderLevel: 100 },
  { code: 'ATOR10', genericName: 'Atorvastatin', strength: '10 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 6, taxRatePercent: 12, reorderLevel: 100 },
  { code: 'MET500', genericName: 'Metformin', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2.5, taxRatePercent: 12, reorderLevel: 200 },
  { code: 'PAN40', genericName: 'Pantoprazole', strength: '40 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 7, taxRatePercent: 12, reorderLevel: 100 },
  { code: 'CET10', genericName: 'Cetirizine', strength: '10 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 1.5, taxRatePercent: 12, reorderLevel: 100 },
  { code: 'ORS', genericName: 'Oral rehydration salts', strength: '21 g', form: 'Sachet', unit: 'sachet', sellingPrice: 20, taxRatePercent: 12, reorderLevel: 50 },
];

const SERVICES: Array<{ code: string; name: string; category: BillableCategory; price: number; taxRatePercent: number }> = [
  { code: 'REG', name: 'Registration fee', category: 'OTHER', price: 100, taxRatePercent: 0 },
  { code: 'DRESS', name: 'Wound dressing', category: 'PROCEDURE', price: 200, taxRatePercent: 0 },
  { code: 'INJ', name: 'Injection administration', category: 'PROCEDURE', price: 50, taxRatePercent: 0 },
  { code: 'NEB', name: 'Nebulisation', category: 'PROCEDURE', price: 150, taxRatePercent: 0 },
  { code: 'ECG', name: 'ECG', category: 'PROCEDURE', price: 300, taxRatePercent: 0 },
];

const isoIn = (days: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + days));

export async function seedPharmacyCatalogue(prisma: PrismaClient, hospitalId: string, receivedByStaffId: string): Promise<void> {
  for (const m of MEDICINES) {
    await prisma.medicine.upsert({ where: { hospitalId_code: { hospitalId, code: m.code } }, create: { ...m, hospitalId }, update: {} });
  }
  for (const s of SERVICES) {
    await prisma.billableService.upsert({ where: { hospitalId_code: { hospitalId, code: s.code } }, create: { ...s, hospitalId }, update: {} });
  }
  const supplier = await prisma.supplier.upsert({ where: { hospitalId_name: { hospitalId, name: 'Demo Pharma Distributors' } }, create: { hospitalId, name: 'Demo Pharma Distributors' }, update: {} });
  const warehouse = await prisma.warehouse.findUniqueOrThrow({ where: { hospitalId_code: { hospitalId, code: 'PHARM-MAIN' } } });
  if ((await prisma.goodsReceipt.count({ where: { hospitalId } })) > 0) return;

  // Opening stock: two batches per medicine, the first expiring sooner, so FEFO is visible.
  await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ v: bigint }[]>`SELECT nextval('goods_receipt_number_seq') AS v`;
    const v = row!.v;
    const grn = await tx.goodsReceipt.create({ data: { grnNumber: `LUM-GRN-${String(v).padStart(6, '0')}`, hospitalId, warehouseId: warehouse.id, supplierId: supplier.id, supplierInvoiceRef: 'OPENING-STOCK', notes: 'Demo opening stock', receivedById: receivedByStaffId } });
    const meds = await tx.medicine.findMany({ where: { hospitalId, code: { in: MEDICINES.map((m) => m.code) } } });
    let n = 0;
    for (const m of meds) {
      for (const [suffix, days, qty] of [['A', 120, 100], ['B', 540, 300]] as const) {
        n++;
        const batch = await tx.medicineBatch.create({ data: { hospitalId, medicineId: m.id, batchNumber: `${m.code}-${suffix}${String(n).padStart(3, '0')}`, expiryDate: isoIn(days), purchasePrice: Math.round(Number(m.sellingPrice) * 70) / 100, sellingPrice: m.sellingPrice } });
        await tx.goodsReceiptItem.create({ data: { receiptId: grn.id, batchId: batch.id, quantity: qty, purchasePrice: batch.purchasePrice } });
        await tx.stockBalance.create({ data: { warehouseId: warehouse.id, batchId: batch.id, quantity: qty } });
        await tx.stockTransaction.create({ data: { hospitalId, warehouseId: warehouse.id, batchId: batch.id, medicineId: m.id, type: 'RECEIPT', quantity: qty, balanceAfter: qty, referenceType: 'GoodsReceipt', referenceId: grn.id, staffId: receivedByStaffId } });
      }
    }
  });
}
