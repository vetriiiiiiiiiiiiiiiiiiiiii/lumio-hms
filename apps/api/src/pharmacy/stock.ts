import type { StockTxnType } from '@lumio/db';
import { Errors } from '../common/http/app-exception';
import type { Tx } from '../clinical/context';

export interface StockMove {
  hospitalId: string;
  warehouseId: string;
  batchId: string;
  medicineId: string;
  type: StockTxnType;
  /** Signed units: positive into the warehouse, negative out. */
  quantity: number;
  /** For hand-over of reserved stock: how many of the units leaving were reserved. */
  fromReserved?: number;
  referenceType?: string;
  referenceId?: string;
  reason?: string;
  staffId?: string | null;
}

/**
 * The only way stock changes. Updates the balance with a guarded single statement (never below
 * zero, never below what is reserved) and writes the ledger row in the same transaction.
 */
export async function moveStock(tx: Tx, m: StockMove): Promise<number> {
  if (!Number.isInteger(m.quantity) || m.quantity === 0) throw new Error('moveStock needs a non-zero whole quantity');
  const fromReserved = m.fromReserved ?? 0;
  let after: number;
  if (m.quantity > 0) {
    const rows = await tx.$queryRaw<{ quantity: number }[]>`
      INSERT INTO "stock_balances" ("id", "warehouseId", "batchId", "quantity", "reserved", "updatedAt")
      VALUES (gen_random_uuid(), ${m.warehouseId}::uuid, ${m.batchId}::uuid, ${m.quantity}, 0, now())
      ON CONFLICT ("warehouseId", "batchId") DO UPDATE
        SET "quantity" = "stock_balances"."quantity" + EXCLUDED."quantity", "updatedAt" = now()
      RETURNING "quantity"`;
    after = rows[0]!.quantity;
  } else {
    const out = -m.quantity;
    // Units not taken from a reservation must come from free (unreserved) stock.
    const rows = await tx.$queryRaw<{ quantity: number }[]>`
      UPDATE "stock_balances"
         SET "quantity" = "quantity" - ${out}, "reserved" = "reserved" - ${fromReserved}, "updatedAt" = now()
       WHERE "warehouseId" = ${m.warehouseId}::uuid AND "batchId" = ${m.batchId}::uuid
         AND "reserved" >= ${fromReserved}
         AND ("quantity" - "reserved") >= ${out - fromReserved}
      RETURNING "quantity"`;
    if (!rows[0]) throw Errors.conflict('Not enough stock of this batch in the warehouse', 'INSUFFICIENT_STOCK');
    after = rows[0].quantity;
  }
  await tx.stockTransaction.create({
    data: {
      hospitalId: m.hospitalId,
      warehouseId: m.warehouseId,
      batchId: m.batchId,
      medicineId: m.medicineId,
      type: m.type,
      quantity: m.quantity,
      balanceAfter: after,
      referenceType: m.referenceType ?? null,
      referenceId: m.referenceId ?? null,
      reason: m.reason ?? null,
      staffId: m.staffId ?? null,
    },
  });
  return after;
}

/**
 * Holds as much as possible, up to `wanted`, of a batch's free stock. The row lock makes a
 * concurrent preparer see the other's reservation, so stock is never reserved twice.
 */
export async function reserveUpTo(tx: Tx, warehouseId: string, batchId: string, wanted: number): Promise<number> {
  const rows = await tx.$queryRaw<{ take: number }[]>`
    WITH cur AS (
      SELECT "id", LEAST(${wanted}::int, "quantity" - "reserved") AS take
        FROM "stock_balances"
       WHERE "warehouseId" = ${warehouseId}::uuid AND "batchId" = ${batchId}::uuid
       FOR UPDATE
    )
    UPDATE "stock_balances" s SET "reserved" = s."reserved" + cur.take, "updatedAt" = now()
      FROM cur WHERE s."id" = cur."id" AND cur.take > 0
    RETURNING cur.take AS take`;
  return rows[0]?.take ?? 0;
}

export async function unreserve(tx: Tx, warehouseId: string, batchId: string, quantity: number): Promise<void> {
  const n = await tx.$executeRaw`
    UPDATE "stock_balances" SET "reserved" = "reserved" - ${quantity}, "updatedAt" = now()
     WHERE "warehouseId" = ${warehouseId}::uuid AND "batchId" = ${batchId}::uuid AND "reserved" >= ${quantity}`;
  if (n !== 1) throw new Error('Reservation release did not match the balance');
}

/** A batch is usable through its expiry date (inclusive), compared in the hospital's local date. */
export const isExpired = (expiryDate: Date, today: string) => expiryDate.toISOString().slice(0, 10) < today;

export interface FefoBatch {
  batchId: string;
  expiryDate: Date;
  available: number;
}

/** First-expiry-first-out: earliest usable batches first; expired batches are never chosen. */
export function fefoPlan(batches: FefoBatch[], wanted: number, today: string): Array<{ batchId: string; quantity: number }> {
  const plan: Array<{ batchId: string; quantity: number }> = [];
  let left = wanted;
  const usable = batches
    .filter((b) => b.available > 0 && !isExpired(b.expiryDate, today))
    .sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime() || a.batchId.localeCompare(b.batchId));
  for (const b of usable) {
    if (left <= 0) break;
    const take = Math.min(left, b.available);
    plan.push({ batchId: b.batchId, quantity: take });
    left -= take;
  }
  return plan;
}
