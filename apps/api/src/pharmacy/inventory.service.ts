import { Injectable } from '@nestjs/common';
import { nextReadableId, Prisma } from '@lumio/db';
import type {
  GoodsReceiptInput,
  LedgerQuery,
  MedicineInput,
  MedicineQuery,
  MedicineTrayInput,
  MedicineUpdateInput,
  StockAdjustmentInput,
  StockQuery,
  StockTransferInput,
  SupplierInput,
  TransferQuery,
} from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { acrossOrganization } from '../common/prisma/scope-helpers';
import { clinicalEvent } from '../clinical/events';
import { has, num, requireAny, requireStaff, type ClinicalCtx, type Db, type Tx } from '../clinical/context';
import { localDate } from '../scheduling/time';
import { isExpired, moveStock } from './stock';

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const dateStr = (d: Date) => d.toISOString().slice(0, 10);

export async function hospitalToday(db: Db, hospitalId: string): Promise<string> {
  const h = await db.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } });
  return localDate(new Date(), h.timezone);
}

export const toMedicineView = (m: Prisma.MedicineGetPayload<object>) => ({
  id: m.id,
  code: m.code,
  genericName: m.genericName,
  brandName: m.brandName,
  strength: m.strength,
  form: m.form,
  unit: m.unit,
  manufacturer: m.manufacturer,
  hsnCode: m.hsnCode,
  sellingPrice: num(m.sellingPrice)!,
  taxRatePercent: num(m.taxRatePercent)!,
  reorderLevel: m.reorderLevel,
  isActive: m.isActive,
  label: [m.brandName ?? m.genericName, m.strength, m.form].filter(Boolean).join(' '),
});

const TRANSFER_INCLUDE = {
  fromHospital: { select: { id: true, name: true } },
  toHospital: { select: { id: true, name: true } },
  fromWarehouse: { select: { id: true, name: true } },
  toWarehouse: { select: { id: true, name: true } },
  requestedBy: { select: { id: true, user: { select: { fullName: true } } } },
  approvedBy: { select: { id: true, user: { select: { fullName: true } } } },
  dispatchedBy: { select: { id: true, user: { select: { fullName: true } } } },
  receivedBy: { select: { id: true, user: { select: { fullName: true } } } },
  items: { include: { medicine: true, sourceBatch: true } },
} satisfies Prisma.StockTransferInclude;
type TransferRow = Prisma.StockTransferGetPayload<{ include: typeof TRANSFER_INCLUDE }>;

/** Medicines, suppliers, stock, ledger and inter-warehouse transfers. Stock moves only through moveStock(). */
@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────── Catalogue ─────────────

  async listMedicines(ctx: ClinicalCtx, q: MedicineQuery) {
    requireAny(ctx, 'inventory.read', 'pharmacy.prescription.read', 'inventory.manage');
    const hospitalId = ctx.scope.hospitalId;
    const showInactive = q.includeInactive && has(ctx, 'inventory.manage');
    const rows = await this.prisma.medicine.findMany({
      where: {
        hospitalId,
        ...(showInactive ? {} : { isActive: true }),
        ...(q.q ? { OR: [{ genericName: { contains: q.q, mode: 'insensitive' } }, { brandName: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: [{ genericName: 'asc' }, { strength: 'asc' }],
      take: 300,
    });
    const today = await hospitalToday(this.prisma, hospitalId);
    const balances = await this.prisma.stockBalance.findMany({
      where: { batch: { medicineId: { in: rows.map((r) => r.id) } }, warehouse: { hospitalId }, quantity: { gt: 0 } },
      include: { batch: { select: { medicineId: true, expiryDate: true } } },
    });
    return rows.map((m) => {
      const mine = balances.filter((b) => b.batch.medicineId === m.id);
      const usable = mine.filter((b) => !isExpired(b.batch.expiryDate, today));
      const available = usable.reduce((s, b) => s + b.quantity - b.reserved, 0);
      const nextExpiry = usable.map((b) => dateStr(b.batch.expiryDate)).sort()[0] ?? null;
      return { ...toMedicineView(m), stock: { onHand: mine.reduce((s, b) => s + b.quantity, 0), available, nextExpiry, low: available <= m.reorderLevel } };
    });
  }

  async createMedicine(ctx: ClinicalCtx, input: MedicineInput) {
    requireAny(ctx, 'inventory.manage');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const m = await tx.medicine.create({ data: { ...input, hospitalId: ctx.scope.hospitalId } });
        await clinicalEvent(this.audit, tx, ctx, 'inventory.medicine.created', 'Medicine', m.id, { code: m.code });
        return toMedicineView(m);
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A medicine with this code already exists', 'CODE_TAKEN');
      throw e;
    }
  }

  async updateMedicine(ctx: ClinicalCtx, id: string, input: MedicineUpdateInput) {
    requireAny(ctx, 'inventory.manage');
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.medicine.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!before) throw Errors.notFound('Medicine');
      const m = await tx.medicine.update({ where: { id }, data: input });
      await clinicalEvent(this.audit, tx, ctx, 'inventory.medicine.updated', 'Medicine', id, {
        fields: Object.keys(input).join(','),
        ...(input.sellingPrice !== undefined ? { priceFrom: num(before.sellingPrice), priceTo: input.sellingPrice } : {}),
      });
      return toMedicineView(m);
    });
  }

  async listSuppliers(ctx: ClinicalCtx) {
    requireAny(ctx, 'inventory.read', 'inventory.manage');
    return this.prisma.supplier.findMany({ where: { hospitalId: ctx.scope.hospitalId, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, gstin: true, phone: true, email: true } });
  }

  async createSupplier(ctx: ClinicalCtx, input: SupplierInput) {
    requireAny(ctx, 'inventory.manage');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.supplier.create({ data: { ...input, hospitalId: ctx.scope.hospitalId } });
        await clinicalEvent(this.audit, tx, ctx, 'inventory.supplier.created', 'Supplier', s.id, {});
        return { id: s.id, name: s.name, gstin: s.gstin, phone: s.phone, email: s.email };
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A supplier with this name already exists', 'NAME_TAKEN');
      throw e;
    }
  }

  /** This hospital's warehouses, plus (for transfers) the other hospitals' warehouses in the organization. */
  async warehouses(ctx: ClinicalCtx) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.read', 'inventory.manage', 'pharmacy.prescription.read');
      const rows = await this.prisma.warehouse.findMany({
        where: { isActive: true, hospital: { organizationId: ctx.scope.organizationId, status: 'ACTIVE' } },
        include: { hospital: { select: { id: true, name: true } } },
        orderBy: [{ hospital: { name: 'asc' } }, { name: 'asc' }],
      });
      return rows.map((w) => ({ id: w.id, code: w.code, name: w.name, type: w.type, hospital: w.hospital, mine: w.hospitalId === ctx.scope.hospitalId }));
    });
  }

  private async ownWarehouse(db: Db, ctx: ClinicalCtx, id: string) {
    const w = await db.warehouse.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
    if (!w) throw Errors.badRequest('Choose a warehouse of this hospital', 'WAREHOUSE_NOT_FOUND');
    if (!w.isActive) throw Errors.conflict('This warehouse is not active', 'WAREHOUSE_INACTIVE');
    return w;
  }

  // ───────────── Goods receipt and adjustments ─────────────

  async receiveGoods(ctx: ClinicalCtx, input: GoodsReceiptInput) {
    requireAny(ctx, 'inventory.manage');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const keys = input.items.map((i) => `${i.medicineId}:${i.batchNumber}`);
    if (new Set(keys).size !== keys.length) throw Errors.badRequest('Each batch of a medicine once per receipt', 'DUPLICATE_BATCH');
    const today = await hospitalToday(this.prisma, hospitalId);
    return this.prisma.$transaction(async (tx) => {
      const wh = await this.ownWarehouse(tx, ctx, input.warehouseId);
      const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, hospitalId, isActive: true } });
      if (!supplier) throw Errors.badRequest('Choose a supplier of this hospital', 'SUPPLIER_NOT_FOUND');
      const meds = await tx.medicine.findMany({ where: { id: { in: input.items.map((i) => i.medicineId) }, hospitalId, isActive: true } });
      const grnNumber = await nextReadableId(tx, 'GOODS_RECEIPT');
      const grn = await tx.goodsReceipt.create({
        data: { grnNumber, hospitalId, warehouseId: wh.id, supplierId: supplier.id, supplierInvoiceRef: input.supplierInvoiceRef ?? null, notes: input.notes ?? null, receivedById: staffId },
      });
      for (const [n, item] of input.items.entries()) {
        const med = meds.find((m) => m.id === item.medicineId);
        if (!med) throw Errors.badRequest('A medicine is not in this hospital’s active catalogue', 'MEDICINE_NOT_AVAILABLE', [{ path: `items.${n}.medicineId`, message: 'Not available' }]);
        if (item.expiryDate <= today) throw Errors.badRequest('Expired or same-day-expiry stock cannot be received', 'BATCH_EXPIRED', [{ path: `items.${n}.expiryDate`, message: 'Already expired' }]);
        const batch = await this.findOrCreateBatch(tx, {
          hospitalId,
          medicineId: med.id,
          batchNumber: item.batchNumber,
          expiryDate: item.expiryDate,
          purchasePrice: item.purchasePrice,
          sellingPrice: item.sellingPrice ?? num(med.sellingPrice)!,
          supplierId: supplier.id,
          path: `items.${n}`,
        });
        await tx.goodsReceiptItem.create({ data: { receiptId: grn.id, batchId: batch.id, quantity: item.quantity, purchasePrice: item.purchasePrice } });
        await moveStock(tx, { hospitalId, warehouseId: wh.id, batchId: batch.id, medicineId: med.id, type: 'RECEIPT', quantity: item.quantity, referenceType: 'GoodsReceipt', referenceId: grn.id, staffId });
      }
      await clinicalEvent(this.audit, tx, ctx, 'inventory.goods.received', 'GoodsReceipt', grn.id, { grnNumber, lines: input.items.length, warehouseId: wh.id }, { eventType: 'inventory.stock.received', payload: { grnId: grn.id } });
      return this.getReceipt(tx, ctx, grn.id);
    });
  }

  private async findOrCreateBatch(
    tx: Tx,
    b: { hospitalId: string; medicineId: string; batchNumber: string; expiryDate: string; purchasePrice: number; sellingPrice: number; supplierId: string | null; path: string },
  ) {
    const existing = await tx.medicineBatch.findUnique({ where: { medicineId_batchNumber: { medicineId: b.medicineId, batchNumber: b.batchNumber } } });
    if (existing) {
      if (dateStr(existing.expiryDate) !== b.expiryDate) {
        throw Errors.conflict(`Batch ${b.batchNumber} is already recorded with expiry ${dateStr(existing.expiryDate)}`, 'BATCH_EXPIRY_MISMATCH');
      }
      return existing;
    }
    return tx.medicineBatch.create({
      data: { hospitalId: b.hospitalId, medicineId: b.medicineId, batchNumber: b.batchNumber, expiryDate: new Date(`${b.expiryDate}T00:00:00Z`), purchasePrice: b.purchasePrice, sellingPrice: b.sellingPrice, supplierId: b.supplierId },
    });
  }

  async getReceipt(db: Db, ctx: ClinicalCtx, id: string) {
    const g = await db.goodsReceipt.findFirst({
      where: { id, hospitalId: ctx.scope.hospitalId },
      include: { supplier: { select: { name: true } }, warehouse: { select: { name: true } }, receivedBy: { select: { user: { select: { fullName: true } } } }, items: { include: { batch: { include: { medicine: true } } } } },
    });
    if (!g) throw Errors.notFound('Goods receipt');
    return {
      id: g.id,
      grnNumber: g.grnNumber,
      supplier: g.supplier.name,
      warehouse: g.warehouse.name,
      supplierInvoiceRef: g.supplierInvoiceRef,
      receivedBy: g.receivedBy.user.fullName,
      createdAt: g.createdAt.toISOString(),
      items: g.items.map((i) => ({ medicine: toMedicineView(i.batch.medicine).label, batchId: i.batchId, batchNumber: i.batch.batchNumber, expiryDate: dateStr(i.batch.expiryDate), quantity: i.quantity, purchasePrice: num(i.purchasePrice) })),
      totalCost: g.items.reduce((s, i) => s + i.quantity * Number(i.purchasePrice), 0),
    };
  }

  async listReceipts(ctx: ClinicalCtx) {
    requireAny(ctx, 'inventory.read', 'inventory.manage');
    const rows = await this.prisma.goodsReceipt.findMany({
      where: { hospitalId: ctx.scope.hospitalId },
      include: { supplier: { select: { name: true } }, warehouse: { select: { name: true } }, items: { select: { quantity: true, purchasePrice: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((g) => ({ id: g.id, grnNumber: g.grnNumber, supplier: g.supplier.name, warehouse: g.warehouse.name, supplierInvoiceRef: g.supplierInvoiceRef, createdAt: g.createdAt.toISOString(), lines: g.items.length, totalCost: g.items.reduce((s, i) => s + i.quantity * Number(i.purchasePrice), 0) }));
  }

  async adjust(ctx: ClinicalCtx, input: StockAdjustmentInput) {
    requireAny(ctx, 'inventory.manage');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    if (input.quantity > 0 && (input.kind === 'DAMAGED' || input.kind === 'EXPIRED')) throw Errors.badRequest('Damaged or expired stock can only be removed', 'INVALID_ADJUSTMENT');
    return this.prisma.$transaction(async (tx) => {
      const wh = await this.ownWarehouse(tx, ctx, input.warehouseId);
      const batch = await tx.medicineBatch.findFirst({ where: { id: input.batchId, hospitalId } });
      if (!batch) throw Errors.notFound('Batch');
      const type = input.quantity > 0 ? (input.kind === 'RETURN' ? 'RETURN_IN' : 'ADJUSTMENT_IN') : input.kind === 'DAMAGED' || input.kind === 'EXPIRED' ? 'WRITE_OFF' : 'ADJUSTMENT_OUT';
      const after = await moveStock(tx, { hospitalId, warehouseId: wh.id, batchId: batch.id, medicineId: batch.medicineId, type, quantity: input.quantity, referenceType: 'Adjustment', reason: `${input.kind}: ${input.reason}`, staffId });
      await clinicalEvent(this.audit, tx, ctx, 'inventory.adjusted', 'MedicineBatch', batch.id, { warehouseId: wh.id, quantity: input.quantity, kind: input.kind, type });
      return { batchId: batch.id, warehouseId: wh.id, type, quantity: input.quantity, balanceAfter: after };
    });
  }

  /** Sets or clears where a medicine is kept in one of this hospital's stores. Pharmacists arrange trays too. */
  async setTray(ctx: ClinicalCtx, input: MedicineTrayInput) {
    requireAny(ctx, 'inventory.manage', 'pharmacy.dispense');
    const hospitalId = ctx.scope.hospitalId;
    return this.prisma.$transaction(async (tx) => {
      const wh = await this.ownWarehouse(tx, ctx, input.warehouseId);
      const med = await tx.medicine.findFirst({ where: { id: input.medicineId, hospitalId }, select: { id: true } });
      if (!med) throw Errors.notFound('Medicine');
      const key = { warehouseId: wh.id, medicineId: med.id };
      const before = await tx.medicineTray.findUnique({ where: { warehouseId_medicineId: key } });
      const location = input.location || null;
      if (location) await tx.medicineTray.upsert({ where: { warehouseId_medicineId: key }, create: { ...key, hospitalId, location }, update: { location } });
      else await tx.medicineTray.deleteMany({ where: key });
      if ((before?.location ?? null) !== location) await clinicalEvent(this.audit, tx, ctx, 'inventory.tray.updated', 'Medicine', med.id, { warehouseId: wh.id, from: before?.location ?? null, to: location });
      return { ...key, location };
    });
  }

  // ───────────── Stock views ─────────────

  async stock(ctx: ClinicalCtx, q: StockQuery) {
    requireAny(ctx, 'inventory.read', 'inventory.manage', 'pharmacy.prescription.read');
    const hospitalId = ctx.scope.hospitalId;
    if (q.warehouseId) await this.ownWarehouse(this.prisma, ctx, q.warehouseId).catch(() => { throw Errors.notFound('Warehouse'); });
    const today = await hospitalToday(this.prisma, hospitalId);
    const horizon = new Date(`${today}T00:00:00Z`);
    horizon.setUTCDate(horizon.getUTCDate() + q.days);
    const balances = await this.prisma.stockBalance.findMany({
      where: {
        warehouse: { hospitalId, ...(q.warehouseId ? { id: q.warehouseId } : {}) },
        quantity: { gt: 0 },
        batch: q.q ? { medicine: { OR: [{ genericName: { contains: q.q, mode: 'insensitive' } }, { brandName: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } } : {},
      },
      include: { warehouse: { select: { id: true, name: true } }, batch: { include: { medicine: true } } },
    });
    const byMedicine = new Map<string, { medicine: ReturnType<typeof toMedicineView>; batches: Array<Record<string, unknown>>; onHand: number; available: number; expired: number }>();
    for (const b of balances) {
      const m = b.batch.medicine;
      const expired = isExpired(b.batch.expiryDate, today);
      const entry = byMedicine.get(m.id) ?? { medicine: toMedicineView(m), batches: [], onHand: 0, available: 0, expired: 0 };
      entry.onHand += b.quantity;
      if (expired) entry.expired += b.quantity;
      else entry.available += b.quantity - b.reserved;
      entry.batches.push({
        batchId: b.batchId,
        batchNumber: b.batch.batchNumber,
        expiryDate: dateStr(b.batch.expiryDate),
        expired,
        expiringSoon: !expired && b.batch.expiryDate <= horizon,
        warehouse: b.warehouse,
        quantity: b.quantity,
        reserved: b.reserved,
        sellingPrice: num(b.batch.sellingPrice),
      });
      byMedicine.set(m.id, entry);
    }
    // Low stock also lists active medicines with nothing on hand.
    if (q.filter === 'low' || q.filter === 'all') {
      const none = await this.prisma.medicine.findMany({ where: { hospitalId, isActive: true, id: { notIn: [...byMedicine.keys()] }, ...(q.q ? { OR: [{ genericName: { contains: q.q, mode: 'insensitive' } }, { brandName: { contains: q.q, mode: 'insensitive' } }] } : {}) } });
      for (const m of none) byMedicine.set(m.id, { medicine: toMedicineView(m), batches: [], onHand: 0, available: 0, expired: 0 });
    }
    const trays = await this.prisma.medicineTray.findMany({ where: { hospitalId, medicineId: { in: [...byMedicine.keys()] } }, select: { medicineId: true, warehouseId: true, location: true } });
    let rows = [...byMedicine.values()].map((r) => ({
      ...r,
      trays: trays.filter((t) => t.medicineId === r.medicine.id).map((t) => ({ warehouseId: t.warehouseId, location: t.location })),
      batches: r.batches.sort((a, b) => String(a.expiryDate).localeCompare(String(b.expiryDate))),
      low: r.available <= r.medicine.reorderLevel,
    }));
    if (q.filter === 'low') rows = rows.filter((r) => r.low && r.medicine.isActive);
    if (q.filter === 'expiring') rows = rows.map((r) => ({ ...r, batches: r.batches.filter((b) => b.expiringSoon) })).filter((r) => r.batches.length);
    if (q.filter === 'expired') rows = rows.map((r) => ({ ...r, batches: r.batches.filter((b) => b.expired) })).filter((r) => r.batches.length);
    return rows.sort((a, b) => a.medicine.genericName.localeCompare(b.medicine.genericName));
  }

  async alerts(ctx: ClinicalCtx) {
    const [low, expiring, expired] = await Promise.all([
      this.stock(ctx, { q: undefined, filter: 'low', days: 90 }),
      this.stock(ctx, { q: undefined, filter: 'expiring', days: 90 }),
      this.stock(ctx, { q: undefined, filter: 'expired', days: 90 }),
    ]);
    return { lowStock: low.length, expiringIn90Days: expiring.reduce((s, r) => s + r.batches.length, 0), expiredBatches: expired.reduce((s, r) => s + r.batches.length, 0) };
  }

  async ledger(ctx: ClinicalCtx, q: LedgerQuery) {
    requireAny(ctx, 'inventory.read', 'inventory.manage');
    const rows = await this.prisma.stockTransaction.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        ...(q.medicineId ? { medicineId: q.medicineId } : {}),
        ...(q.batchId ? { batchId: q.batchId } : {}),
        ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lt: new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000) } : {}) } } : {}),
      },
      include: { batch: { select: { batchNumber: true } }, medicine: true, warehouse: { select: { name: true } }, staff: { select: { user: { select: { fullName: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    return rows.map((t) => ({
      id: t.id,
      at: t.createdAt.toISOString(),
      type: t.type,
      quantity: t.quantity,
      balanceAfter: t.balanceAfter,
      medicine: toMedicineView(t.medicine).label,
      batchNumber: t.batch.batchNumber,
      warehouse: t.warehouse.name,
      referenceType: t.referenceType,
      referenceId: t.referenceId,
      reason: t.reason,
      by: t.staff?.user.fullName ?? null,
    }));
  }

  /** Compares every balance with the sum of its ledger rows. An empty list means they agree. */
  async reconciliation(ctx: ClinicalCtx) {
    requireAny(ctx, 'inventory.manage');
    const rows = await this.prisma.$queryRaw<Array<{ warehouseId: string; batchId: string; balance: number; ledger: number }>>`
      SELECT COALESCE(b."warehouseId", l."warehouseId") AS "warehouseId", COALESCE(b."batchId", l."batchId") AS "batchId",
             COALESCE(b."quantity", 0)::int AS balance, COALESCE(l.total, 0)::int AS ledger
        FROM (SELECT sb.* FROM "stock_balances" sb JOIN "warehouses" w ON w."id" = sb."warehouseId" WHERE w."hospitalId" = ${ctx.scope.hospitalId}::uuid) b
        FULL OUTER JOIN (SELECT "warehouseId", "batchId", SUM("quantity") AS total FROM "stock_transactions" WHERE "hospitalId" = ${ctx.scope.hospitalId}::uuid GROUP BY 1, 2) l
          ON l."warehouseId" = b."warehouseId" AND l."batchId" = b."batchId"
       WHERE COALESCE(b."quantity", 0) <> COALESCE(l.total, 0)`;
    const checked = await this.prisma.stockBalance.count({ where: { warehouse: { hospitalId: ctx.scope.hospitalId } } });
    return { checkedBalances: checked, mismatches: rows, ok: rows.length === 0 };
  }

  // ───────────── Transfers ─────────────

  private transferView(t: TransferRow, hospitalId: string) {
    return {
      id: t.id,
      transferNumber: t.transferNumber,
      status: t.status,
      direction: t.fromHospitalId === hospitalId ? (t.toHospitalId === hospitalId ? 'internal' : 'out') : 'in',
      from: { hospital: t.fromHospital, warehouse: t.fromWarehouse },
      to: { hospital: t.toHospital, warehouse: t.toWarehouse },
      reason: t.reason,
      requestedBy: t.requestedBy.user.fullName,
      requestedAt: t.requestedAt.toISOString(),
      approvedBy: t.approvedBy?.user.fullName ?? null,
      approvedAt: t.approvedAt?.toISOString() ?? null,
      dispatchedBy: t.dispatchedBy?.user.fullName ?? null,
      dispatchedAt: t.dispatchedAt?.toISOString() ?? null,
      receivedBy: t.receivedBy?.user.fullName ?? null,
      receivedAt: t.receivedAt?.toISOString() ?? null,
      cancelReason: t.cancelReason,
      items: t.items.map((i) => ({ id: i.id, medicine: toMedicineView(i.medicine).label, medicineCode: i.medicine.code, batchNumber: i.sourceBatch.batchNumber, expiryDate: dateStr(i.sourceBatch.expiryDate), quantity: i.quantity, receivedBatchId: i.receivedBatchId })),
    };
  }

  private async loadTransfer(db: Db, ctx: ClinicalCtx, id: string) {
    const t = await db.stockTransfer.findFirst({ where: { id, OR: [{ fromHospitalId: ctx.scope.hospitalId }, { toHospitalId: ctx.scope.hospitalId }] }, include: TRANSFER_INCLUDE });
    if (!t) throw Errors.notFound('Stock transfer');
    return t;
  }

  async listTransfers(ctx: ClinicalCtx, q: TransferQuery) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.read', 'inventory.manage');
      const h = ctx.scope.hospitalId;
      const dir = q.direction === 'out' ? { fromHospitalId: h } : q.direction === 'in' ? { toHospitalId: h } : { OR: [{ fromHospitalId: h }, { toHospitalId: h }] };
      const status = q.status === 'open' ? { status: { in: ['REQUESTED', 'APPROVED', 'DISPATCHED'] as const } } : q.status === 'all' ? {} : { status: q.status };
      const rows = await this.prisma.stockTransfer.findMany({ where: { ...dir, ...(status as object) }, include: TRANSFER_INCLUDE, orderBy: { requestedAt: 'desc' }, take: 100 });
      return rows.map((t) => this.transferView(t, h));
    });
  }

  async getTransfer(ctx: ClinicalCtx, id: string) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.read', 'inventory.manage');
      return this.transferView(await this.loadTransfer(this.prisma, ctx, id), ctx.scope.hospitalId);
    });
  }

  async createTransfer(ctx: ClinicalCtx, input: StockTransferInput) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.manage');
      const staffId = requireStaff(ctx);
      const hospitalId = ctx.scope.hospitalId;
      if (input.fromWarehouseId === input.toWarehouseId) throw Errors.badRequest('Choose a different destination warehouse', 'SAME_WAREHOUSE');
      const today = await hospitalToday(this.prisma, hospitalId);
      return this.prisma.$transaction(async (tx) => {
        const from = await this.ownWarehouse(tx, ctx, input.fromWarehouseId);
        const to = await tx.warehouse.findFirst({ where: { id: input.toWarehouseId, isActive: true, hospital: { organizationId: ctx.scope.organizationId, status: 'ACTIVE' } } });
        if (!to) throw Errors.badRequest('The destination must be an active warehouse of this organization', 'WAREHOUSE_NOT_FOUND');
        const balances = await tx.stockBalance.findMany({ where: { warehouseId: from.id, batchId: { in: input.items.map((i) => i.batchId) } }, include: { batch: true } });
        for (const [n, item] of input.items.entries()) {
          const b = balances.find((x) => x.batchId === item.batchId);
          if (!b || b.batch.hospitalId !== hospitalId) throw Errors.badRequest('This batch is not in the source warehouse', 'BATCH_NOT_IN_WAREHOUSE', [{ path: `items.${n}.batchId`, message: 'Not in warehouse' }]);
          if (isExpired(b.batch.expiryDate, today)) throw Errors.conflict('Expired stock cannot be transferred; write it off instead', 'BATCH_EXPIRED');
          if (b.quantity - b.reserved < item.quantity) throw Errors.conflict(`Only ${b.quantity - b.reserved} free units of batch ${b.batch.batchNumber}`, 'INSUFFICIENT_STOCK');
        }
        const transferNumber = await nextReadableId(tx, 'STOCK_TRANSFER');
        const t = await tx.stockTransfer.create({
          data: {
            transferNumber,
            fromHospitalId: hospitalId,
            fromWarehouseId: from.id,
            toHospitalId: to.hospitalId,
            toWarehouseId: to.id,
            reason: input.reason ?? null,
            requestedById: staffId,
            items: { create: input.items.map((i) => ({ sourceBatchId: i.batchId, quantity: i.quantity, medicineId: balances.find((b) => b.batchId === i.batchId)!.batch.medicineId })) },
          },
        });
        await clinicalEvent(this.audit, tx, ctx, 'inventory.transfer.requested', 'StockTransfer', t.id, { transferNumber, toHospitalId: to.hospitalId, lines: input.items.length });
        return this.transferView(await this.loadTransfer(tx, ctx, t.id), hospitalId);
      });
    });
  }

  async approveTransfer(ctx: ClinicalCtx, id: string) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.transfer.approve');
      const staffId = requireStaff(ctx);
      return this.prisma.$transaction(async (tx) => {
        const t = await this.loadTransfer(tx, ctx, id);
        if (t.fromHospitalId !== ctx.scope.hospitalId) throw Errors.forbidden('Only the sending hospital approves a transfer', 'NOT_SENDING_HOSPITAL');
        if (t.requestedById === staffId) throw Errors.forbidden('Someone other than the requester must approve', 'SELF_APPROVAL');
        const n = await tx.stockTransfer.updateMany({ where: { id, status: 'REQUESTED' }, data: { status: 'APPROVED', approvedById: staffId, approvedAt: new Date() } });
        if (n.count !== 1) throw Errors.conflict('Only a requested transfer can be approved', 'INVALID_STATUS_TRANSITION');
        await clinicalEvent(this.audit, tx, ctx, 'inventory.transfer.approved', 'StockTransfer', id, { transferNumber: t.transferNumber });
        return this.transferView(await this.loadTransfer(tx, ctx, id), ctx.scope.hospitalId);
      });
    });
  }

  async dispatchTransfer(ctx: ClinicalCtx, id: string) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.manage');
      const staffId = requireStaff(ctx);
      const today = await hospitalToday(this.prisma, ctx.scope.hospitalId);
      return this.prisma.$transaction(async (tx) => {
        const t = await this.loadTransfer(tx, ctx, id);
        if (t.fromHospitalId !== ctx.scope.hospitalId) throw Errors.forbidden('Only the sending hospital dispatches a transfer', 'NOT_SENDING_HOSPITAL');
        const n = await tx.stockTransfer.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'DISPATCHED', dispatchedById: staffId, dispatchedAt: new Date() } });
        if (n.count !== 1) throw Errors.conflict('Only an approved transfer can be dispatched', 'INVALID_STATUS_TRANSITION');
        for (const i of t.items) {
          if (isExpired(i.sourceBatch.expiryDate, today)) throw Errors.conflict(`Batch ${i.sourceBatch.batchNumber} has expired; cancel the transfer`, 'BATCH_EXPIRED');
          await moveStock(tx, { hospitalId: t.fromHospitalId, warehouseId: t.fromWarehouseId, batchId: i.sourceBatchId, medicineId: i.medicineId, type: 'TRANSFER_OUT', quantity: -i.quantity, referenceType: 'StockTransfer', referenceId: t.id, staffId });
        }
        await clinicalEvent(this.audit, tx, ctx, 'inventory.transfer.dispatched', 'StockTransfer', id, { transferNumber: t.transferNumber });
        return this.transferView(await this.loadTransfer(tx, ctx, id), ctx.scope.hospitalId);
      });
    });
  }

  /** Received by the destination hospital. Medicines are matched by catalogue code there. */
  async receiveTransfer(ctx: ClinicalCtx, id: string) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.manage');
      const staffId = requireStaff(ctx);
      return this.prisma.$transaction(async (tx) => {
        const t = await this.loadTransfer(tx, ctx, id);
        if (t.toHospitalId !== ctx.scope.hospitalId) throw Errors.forbidden('Only the receiving hospital can receive this transfer', 'NOT_RECEIVING_HOSPITAL');
        const n = await tx.stockTransfer.updateMany({ where: { id, status: 'DISPATCHED' }, data: { status: 'RECEIVED', receivedById: staffId, receivedAt: new Date() } });
        if (n.count !== 1) throw Errors.conflict('Only a dispatched transfer can be received', 'INVALID_STATUS_TRANSITION');
        const sameHospital = t.fromHospitalId === t.toHospitalId;
        const missing: string[] = [];
        const targets = new Map<string, string>();
        if (!sameHospital) {
          const codes = [...new Set(t.items.map((i) => i.medicine.code))];
          const local = await tx.medicine.findMany({ where: { hospitalId: t.toHospitalId, code: { in: codes } } });
          for (const c of codes) {
            const m = local.find((x) => x.code === c);
            if (m) targets.set(c, m.id);
            else missing.push(c);
          }
          if (missing.length) throw Errors.conflict(`Add these medicines to this hospital's catalogue first: ${missing.join(', ')}`, 'MEDICINE_NOT_IN_CATALOGUE');
        }
        for (const i of t.items) {
          const batch = sameHospital
            ? i.sourceBatch
            : await this.findOrCreateBatch(tx, {
                hospitalId: t.toHospitalId,
                medicineId: targets.get(i.medicine.code)!,
                batchNumber: i.sourceBatch.batchNumber,
                expiryDate: dateStr(i.sourceBatch.expiryDate),
                purchasePrice: Number(i.sourceBatch.purchasePrice),
                sellingPrice: Number(i.sourceBatch.sellingPrice),
                supplierId: null,
                path: 'items',
              });
          await moveStock(tx, { hospitalId: t.toHospitalId, warehouseId: t.toWarehouseId, batchId: batch.id, medicineId: batch.medicineId, type: 'TRANSFER_IN', quantity: i.quantity, referenceType: 'StockTransfer', referenceId: t.id, staffId });
          await tx.stockTransferItem.update({ where: { id: i.id }, data: { receivedBatchId: batch.id } });
        }
        await clinicalEvent(this.audit, tx, ctx, 'inventory.transfer.received', 'StockTransfer', id, { transferNumber: t.transferNumber, fromHospitalId: t.fromHospitalId });
        return this.transferView(await this.loadTransfer(tx, ctx, id), ctx.scope.hospitalId);
      });
    });
  }

  async cancelTransfer(ctx: ClinicalCtx, id: string, reason: string) {
    return acrossOrganization(this.prisma, ctx.scope.organizationId, async () => {
      requireAny(ctx, 'inventory.manage');
      const staffId = requireStaff(ctx);
      return this.prisma.$transaction(async (tx) => {
        const t = await this.loadTransfer(tx, ctx, id);
        if (t.fromHospitalId !== ctx.scope.hospitalId) throw Errors.forbidden('Only the sending hospital can cancel a transfer', 'NOT_SENDING_HOSPITAL');
        const n = await tx.stockTransfer.updateMany({ where: { id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'CANCELLED', cancelledById: staffId, cancelledAt: new Date(), cancelReason: reason } });
        if (n.count !== 1) throw Errors.conflict('A dispatched transfer cannot be cancelled', 'INVALID_STATUS_TRANSITION');
        await clinicalEvent(this.audit, tx, ctx, 'inventory.transfer.cancelled', 'StockTransfer', id, { transferNumber: t.transferNumber });
        return this.transferView(await this.loadTransfer(tx, ctx, id), ctx.scope.hospitalId);
      });
    });
  }
}
