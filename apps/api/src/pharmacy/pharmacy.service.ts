import { Injectable } from '@nestjs/common';
import { nextReadableId, type Prisma } from '@lumio/db';
import type { CreateDispensationInput, DispenseInput, FormularyQuery, PharmacyQueueQuery, PrepareDispensationInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { clinicalEvent } from '../clinical/events';
import { num, requireAny, requireStaff, type ClinicalCtx, type Db, type Tx } from '../clinical/context';
import { allergyConflicts } from '../clinical/allergy';
import { reportedAllergens, withReported } from '../clinical/health-profile';
import { courseQuantity, isEquivalent } from './assist';
import { hospitalToday, toMedicineView } from './inventory.service';
import { fefoPlan, isExpired, moveStock, reserveUpTo, unreserve } from './stock';

const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;
export const DISPENSATION_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
  visit: { select: { id: true, visitNumber: true } },
  warehouse: { select: { id: true, name: true } },
  prescription: { select: { id: true, prescriptionNumber: true, finalizedAt: true, notes: true, prescriber: PERSON } },
  createdBy: PERSON,
  preparedBy: PERSON,
  dispensedBy: PERSON,
  items: {
    orderBy: { prescriptionItem: { sortOrder: 'asc' } },
    include: { prescriptionItem: true, medicine: true, allocations: { include: { batch: true } } },
  },
} satisfies Prisma.DispensationInclude;
type DispRow = Prisma.DispensationGetPayload<{ include: typeof DISPENSATION_INCLUDE }>;

const dateStr = (d: Date) => d.toISOString().slice(0, 10);

/** Whole units to give: the prescribed quantity rounded up, if the doctor gave one. */
export const unitsRequested = (q: Prisma.Decimal | null) => (q === null ? null : Math.max(1, Math.ceil(Number(q))));

export function toDispensationView(d: DispRow) {
  return {
    id: d.id,
    dispenseNumber: d.dispenseNumber,
    token: d.tokenNumber,
    tokenDate: dateStr(d.tokenDate),
    status: d.status,
    patient: { ...d.patient, dateOfBirth: dateStr(d.patient.dateOfBirth) },
    visit: d.visit,
    warehouse: d.warehouse,
    prescription: { id: d.prescription.id, prescriptionNumber: d.prescription.prescriptionNumber, finalizedAt: d.prescription.finalizedAt?.toISOString() ?? null, notes: d.prescription.notes, prescriber: d.prescription.prescriber.user.fullName },
    createdBy: d.createdBy.user.fullName,
    createdAt: d.createdAt.toISOString(),
    preparedBy: d.preparedBy?.user.fullName ?? null,
    readyAt: d.readyAt?.toISOString() ?? null,
    dispensedBy: d.dispensedBy?.user.fullName ?? null,
    dispensedAt: d.dispensedAt?.toISOString() ?? null,
    cancelReason: d.cancelReason,
    items: d.items.map((i) => {
      const live = i.allocations.filter((a) => !a.released);
      return {
        id: i.id,
        prescribed: {
          name: i.prescriptionItem.medicineName,
          strength: i.prescriptionItem.strength,
          form: i.prescriptionItem.form,
          dose: i.prescriptionItem.dose,
          route: i.prescriptionItem.route,
          timing: i.prescriptionItem.timing,
          frequency: i.prescriptionItem.frequency,
          durationDays: i.prescriptionItem.durationDays,
          quantity: num(i.prescriptionItem.quantity),
          instructions: i.prescriptionItem.instructions,
        },
        quantityRequested: i.quantityRequested,
        quantityReserved: i.quantityReserved,
        quantityDispensed: i.quantityDispensed,
        status: i.status,
        note: i.note,
        medicine: i.medicine ? toMedicineView(i.medicine) : null,
        batches: live.map((a) => ({ batchId: a.batchId, batchNumber: a.batch.batchNumber, expiryDate: dateStr(a.batch.expiryDate), quantity: a.quantity, unitPrice: num(a.unitPrice), dispensed: a.dispensed })),
        amount: live.reduce((s, a) => s + a.quantity * Number(a.unitPrice), 0),
      };
    }),
  };
}

/**
 * Prescription → token → FEFO preparation (stock reserved) → hand-over (stock leaves the ledger).
 * Partial supply is explicit per line: READY, SHORT, UNAVAILABLE or SKIPPED.
 */
@Injectable()
export class PharmacyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async load(db: Db, ctx: ClinicalCtx, id: string) {
    const d = await db.dispensation.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: DISPENSATION_INCLUDE });
    if (!d) throw Errors.notFound('Dispensation');
    return d;
  }

  /** Finalized prescriptions not yet at the counter, and dispensations by status. */
  async queue(ctx: ClinicalCtx, q: PharmacyQueueQuery) {
    requireAny(ctx, 'pharmacy.prescription.read');
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(this.prisma, hospitalId);
    const search: Prisma.PatientWhereInput | undefined = q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { globalPatientId: { contains: q.q.toUpperCase() } }] } : undefined;
    const since = new Date(Date.now() - 7 * 86_400_000);
    const incoming =
      q.status === 'waiting'
        ? await this.prisma.prescription.findMany({
            where: { hospitalId, status: 'FINALIZED', dispensation: null, finalizedAt: { gte: since }, ...(search ? { patient: search } : {}) },
            include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, prescriber: PERSON, visit: { select: { visitNumber: true } }, items: { select: { id: true } } },
            orderBy: { finalizedAt: 'asc' },
            take: 100,
          })
        : [];
    const statuses: Prisma.EnumDispensationStatusFilter = q.status === 'waiting' ? { in: ['QUEUED', 'READY'] } : q.status === 'all' ? {} : { equals: q.status };
    const date = q.date ?? (q.status === 'DISPENSED' || q.status === 'CANCELLED' || q.status === 'all' ? today : undefined);
    const dispensations = await this.prisma.dispensation.findMany({
      where: { hospitalId, status: statuses, ...(date ? { tokenDate: new Date(`${date}T00:00:00Z`) } : {}), ...(search ? { patient: search } : {}) },
      include: DISPENSATION_INCLUDE,
      orderBy: [{ tokenDate: 'asc' }, { tokenNumber: 'asc' }],
      take: 200,
    });
    return {
      today,
      incoming: incoming.map((p) => ({ prescriptionId: p.id, prescriptionNumber: p.prescriptionNumber, finalizedAt: p.finalizedAt?.toISOString() ?? null, patient: p.patient, prescriber: p.prescriber.user.fullName, visitNumber: p.visit.visitNumber, lines: p.items.length })),
      dispensations: dispensations.map(toDispensationView),
    };
  }

  async get(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'pharmacy.prescription.read');
    return toDispensationView(await this.load(this.prisma, ctx, id));
  }

  /** Catalogue medicines that look like a prescribed name, with free stock in the warehouse. */
  async suggestions(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'pharmacy.prescription.read');
    const d = await this.load(this.prisma, ctx, id);
    const today = await hospitalToday(this.prisma, ctx.scope.hospitalId);
    const out: Record<string, unknown[]> = {};
    for (const i of d.items) {
      const words = i.prescriptionItem.medicineName.split(/[\s,/()+-]+/).filter((w) => w.length >= 3).slice(0, 3);
      const matched = await this.prisma.medicine.findMany({
        where: { hospitalId: ctx.scope.hospitalId, isActive: true, OR: [...(i.prescriptionItem.medicineId ? [{ id: i.prescriptionItem.medicineId }] : []), ...words.flatMap((w) => [{ genericName: { contains: w, mode: 'insensitive' as const } }, { brandName: { contains: w, mode: 'insensitive' as const } }])] },
        take: 8,
      });
      // Other brands of the same generic, so a brand that is out of stock has its equivalents listed.
      const others = matched.length
        ? await this.prisma.medicine.findMany({ where: { hospitalId: ctx.scope.hospitalId, isActive: true, id: { notIn: matched.map((m) => m.id) }, OR: [...new Set(matched.map((m) => m.genericName))].map((g) => ({ genericName: { equals: g, mode: 'insensitive' as const } })) }, take: 20 })
        : [];
      const meds = [...matched, ...others];
      const bal = await this.prisma.stockBalance.findMany({ where: { warehouseId: d.warehouseId, batch: { medicineId: { in: meds.map((m) => m.id) } } }, include: { batch: true } });
      const trays = new Map((await this.prisma.medicineTray.findMany({ where: { warehouseId: d.warehouseId, medicineId: { in: meds.map((m) => m.id) } } })).map((t) => [t.medicineId, t.location]));
      out[i.id] = meds
        .map((m) => ({
          ...toMedicineView(m),
          tray: trays.get(m.id) ?? null,
          available: bal.filter((b) => b.batch.medicineId === m.id && !isExpired(b.batch.expiryDate, today)).reduce((s, b) => s + b.quantity - b.reserved, 0),
          equivalentIds: meds.filter((o) => o.id !== m.id && isEquivalent(m, o)).map((o) => o.id),
          /** The doctor picked exactly this one from stock. */
          chosenByDoctor: m.id === i.prescriptionItem.medicineId,
          strengthMatches: Boolean(i.prescriptionItem.strength && m.strength && m.strength.replace(/\s/g, '').toLowerCase() === i.prescriptionItem.strength.replace(/\s/g, '').toLowerCase()),
        }))
        .sort((a, b) => Number(b.chosenByDoctor) - Number(a.chosenByDoctor) || Number(b.strengthMatches) - Number(a.strengthMatches) || b.available - a.available);
    }
    return out;
  }

  /** Active allergies from every hospital, as the doctor sees them: a missed allergy is worse than a shared one. */
  private async allergies(db: Db, patientId: string) {
    const recorded = await db.allergy.findMany({ where: { patientId, status: 'ACTIVE' }, select: { allergen: true, reaction: true, severity: true }, orderBy: { createdAt: 'asc' } });
    return withReported<{ allergen: string; reaction: string | null; severity: string }>(recorded, await reportedAllergens(db, patientId), (allergen) => ({ allergen, reaction: 'Told by the patient, not confirmed', severity: 'UNKNOWN' }));
  }

  /** What the pharmacist should know before preparing. Nothing here changes the prescription. */
  async assist(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'pharmacy.prescription.read');
    const d = await this.load(this.prisma, ctx, id);
    const [allergies, rx, recent] = await Promise.all([
      this.allergies(this.prisma, d.patientId),
      // The doctor's reason for prescribing despite an allergy is kept with the finalizing entry.
      this.prisma.auditLog.findFirst({ where: { hospitalId: ctx.scope.hospitalId, entityType: 'Prescription', entityId: d.prescriptionId, metadata: { path: ['allergyOverride'], equals: true } }, orderBy: { occurredAt: 'desc' }, select: { metadata: true } }),
      this.prisma.dispensationItem.findMany({
        where: { quantityDispensed: { gt: 0 }, dispensation: { patientId: d.patientId, hospitalId: ctx.scope.hospitalId, id: { not: id }, dispensedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } },
        include: { medicine: true, dispensation: { select: { dispensedAt: true } } },
        orderBy: { dispensation: { dispensedAt: 'desc' } },
      }),
    ]);
    const allergens = allergies.map((a) => a.allergen);
    return {
      allergies,
      doctorOverrideReason: (rx?.metadata as { overrideReason?: string } | null)?.overrideReason ?? null,
      items: Object.fromEntries(
        d.items.map((i) => {
          const name = i.prescriptionItem.medicineName.toLowerCase();
          return [
            i.id,
            {
              allergens: [...new Set(allergyConflicts([i.prescriptionItem], allergens).map((c) => c.allergen))],
              courseQuantity: courseQuantity(i.prescriptionItem),
              recent: recent
                .filter((r) => r.prescribedName.toLowerCase() === name || (r.medicine && (name.includes(r.medicine.genericName.toLowerCase()) || (r.medicine.brandName && name.includes(r.medicine.brandName.toLowerCase())))))
                .slice(0, 3)
                .map((r) => ({ name: r.medicine ? toMedicineView(r.medicine).label : r.prescribedName, quantity: r.quantityDispensed, at: r.dispensation.dispensedAt!.toISOString() })),
            },
          ];
        }),
      ),
    };
  }

  /** Puts a finalized prescription in the pharmacy queue with today's token. */
  async create(ctx: ClinicalCtx, input: CreateDispensationInput) {
    requireAny(ctx, 'pharmacy.token.manage');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction((tx) => this.createInTx(tx, ctx, staffId, input));
  }

  /** What the doctor sees while prescribing: the catalogue with free, unexpired stock at this hospital's pharmacies. */
  async formulary(ctx: ClinicalCtx, q: FormularyQuery) {
    requireAny(ctx, 'prescription.create', 'pharmacy.prescription.read');
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(this.prisma, hospitalId);
    const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
    const free = await this.prisma.stockBalance.findMany({
      where: { quantity: { gt: 0 }, warehouse: { hospitalId, isActive: true, type: 'PHARMACY' }, batch: { expiryDate: { gt: new Date(`${today}T00:00:00Z`) } } },
      select: { quantity: true, reserved: true, batch: { select: { medicineId: true, expiryDate: true } } },
    });
    const stock = new Map<string, number>();
    for (const b of free) if (!isExpired(b.batch.expiryDate, today)) stock.set(b.batch.medicineId, (stock.get(b.batch.medicineId) ?? 0) + b.quantity - b.reserved);
    const meds = await this.prisma.medicine.findMany({
      where: { hospitalId, isActive: true, ...(contains ? { OR: [{ genericName: contains }, { brandName: contains }, { code: contains }] } : {}), ...(q.inStock === 'true' ? { id: { in: [...stock].filter(([, n]) => n > 0).map(([id]) => id) } } : {}) },
      orderBy: [{ genericName: 'asc' }, { strength: 'asc' }],
      take: 60,
    });
    return meds
      .map((m) => ({ id: m.id, label: toMedicineView(m).label, genericName: m.genericName, brandName: m.brandName, strength: m.strength, form: m.form, unit: m.unit, price: num(m.sellingPrice)!, available: stock.get(m.id) ?? 0, low: (stock.get(m.id) ?? 0) <= m.reorderLevel }))
      .sort((a, b) => Number(b.available > 0) - Number(a.available > 0));
  }

  /** Issues tokens for a visit's finalized prescriptions that have none. Runs in the doctor's transaction; the caller has checked the doctor. */
  async sendVisit(tx: Tx, ctx: ClinicalCtx, visitId: string): Promise<{ tokens: number[]; waiting: number }> {
    const hospitalId = ctx.scope.hospitalId;
    const open = await tx.prescription.findMany({ where: { visitId, hospitalId, status: 'FINALIZED', dispensation: null }, orderBy: { finalizedAt: 'asc' }, select: { id: true } });
    if (open.length === 0) return { tokens: [], waiting: 0 };
    // A hospital without its own pharmacy still closes the file; the prescription can be bought outside.
    if (!(await tx.warehouse.count({ where: { hospitalId, isActive: true, type: 'PHARMACY' } }))) return { tokens: [], waiting: open.length };
    const tokens: number[] = [];
    for (const p of open) tokens.push((await this.createInTx(tx, ctx, requireStaff(ctx), { prescriptionId: p.id })).token);
    return { tokens, waiting: 0 };
  }

  /** The prescription is no longer valid: cancels a token that was not handed over yet and frees its stock. */
  async withdraw(tx: Tx, ctx: ClinicalCtx, prescriptionId: string, reason: string) {
    const d = await tx.dispensation.findFirst({ where: { prescriptionId, hospitalId: ctx.scope.hospitalId, status: { in: ['QUEUED', 'READY'] } }, select: { id: true } });
    if (d) await this.cancelInTx(tx, ctx, d.id, reason);
  }

  private async createInTx(tx: Tx, ctx: ClinicalCtx, staffId: string, input: CreateDispensationInput) {
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(tx, hospitalId);
    const p = await tx.prescription.findFirst({ where: { id: input.prescriptionId, hospitalId }, include: { items: { orderBy: { sortOrder: 'asc' } }, dispensation: { select: { id: true } }, patient: { select: { status: true } } } });
    if (!p) throw Errors.notFound('Prescription');
    if (p.status !== 'FINALIZED') throw Errors.conflict('Only a finalized, current prescription can be dispensed', 'PRESCRIPTION_NOT_FINAL');
    if (p.patient.status === 'MERGED') throw Errors.conflict('This patient record was merged into another', 'PATIENT_MERGED');
    if (p.dispensation) throw Errors.conflict('This prescription is already at the pharmacy', 'ALREADY_QUEUED');
    const wh = input.warehouseId
      ? await tx.warehouse.findFirst({ where: { id: input.warehouseId, hospitalId, isActive: true } })
      : await tx.warehouse.findFirst({ where: { hospitalId, isActive: true, type: 'PHARMACY' }, orderBy: { createdAt: 'asc' } });
    if (!wh) throw Errors.badRequest('No active pharmacy warehouse in this hospital', 'WAREHOUSE_NOT_FOUND');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pharmacy-token:${hospitalId}:${today}`}))`;
    const last = await tx.dispensation.aggregate({ where: { hospitalId, tokenDate: new Date(`${today}T00:00:00Z`) }, _max: { tokenNumber: true } });
    const dispenseNumber = await nextReadableId(tx, 'PHARMACY_TOKEN');
    const d = await tx.dispensation.create({
      data: {
        dispenseNumber,
        hospitalId,
        patientId: p.patientId,
        visitId: p.visitId,
        prescriptionId: p.id,
        warehouseId: wh.id,
        tokenDate: new Date(`${today}T00:00:00Z`),
        tokenNumber: (last._max.tokenNumber ?? 0) + 1,
        createdById: staffId,
        items: { create: p.items.map((i) => ({ prescriptionItemId: i.id, prescribedName: i.medicineName, quantityRequested: unitsRequested(i.quantity) })) },
      },
    });
    await clinicalEvent(this.audit, tx, ctx, 'pharmacy.token.created', 'Dispensation', d.id, { dispenseNumber, token: d.tokenNumber, prescriptionId: p.id }, { eventType: 'pharmacy.token.created', payload: { dispensationId: d.id, patientId: p.patientId, token: d.tokenNumber } });
    return toDispensationView(await this.load(tx, ctx, d.id));
  }

  private async releaseAll(tx: Tx, d: DispRow) {
    for (const i of d.items) {
      for (const a of i.allocations.filter((x) => !x.released && !x.dispensed)) {
        await unreserve(tx, d.warehouseId, a.batchId, a.quantity);
        await tx.dispensationAllocation.update({ where: { id: a.id }, data: { released: true } });
      }
    }
  }

  /** Chooses a medicine and quantity per line and reserves stock FEFO. Can be redone until hand-over. */
  async prepare(ctx: ClinicalCtx, id: string, input: PrepareDispensationInput) {
    requireAny(ctx, 'pharmacy.dispense');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(this.prisma, hospitalId);
    return this.prisma.$transaction(async (tx) => {
      // Lock the dispensation so two preparers, or a doctor withdrawing the prescription, cannot cross.
      await tx.$executeRaw`SELECT 1 FROM "dispensations" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const d = await this.load(tx, ctx, id);
      if (d.status !== 'QUEUED' && d.status !== 'READY') throw Errors.conflict('Only a waiting prescription can be prepared', 'INVALID_STATUS_TRANSITION');
      const lines = new Map(input.items.map((i) => [i.itemId, i]));
      for (const i of input.items) if (!d.items.some((x) => x.id === i.itemId)) throw Errors.badRequest('A line is not part of this prescription', 'ITEM_NOT_IN_DISPENSATION');
      const missing = d.items.filter((i) => !lines.has(i.id));
      if (missing.length) throw Errors.badRequest('Decide every line (give a quantity, or 0 to skip it)', 'ITEMS_INCOMPLETE', missing.map((m) => ({ path: 'items', message: m.prescribedName })));
      await this.releaseAll(tx, d);
      const meds = await tx.medicine.findMany({ where: { hospitalId, isActive: true, id: { in: input.items.map((i) => i.medicineId).filter((x): x is string => Boolean(x)) } } });
      const allergens = (await this.allergies(tx, d.patientId)).map((a) => a.allergen);
      let short = 0;
      let allergyChecked = 0;
      for (const item of d.items) {
        const line = lines.get(item.id)!;
        if (line.quantity === 0) {
          await tx.dispensationItem.update({ where: { id: item.id }, data: { status: 'SKIPPED', medicineId: line.medicineId ?? null, quantityReserved: 0, note: line.note ?? null } });
          continue;
        }
        const med = meds.find((m) => m.id === line.medicineId);
        if (!med) throw Errors.badRequest('A chosen medicine is not in the active catalogue', 'MEDICINE_NOT_AVAILABLE');
        const names = [item.prescribedName, med.genericName, med.brandName].filter((n): n is string => Boolean(n));
        const hits = allergyConflicts(names.map((medicineName) => ({ medicineName })), allergens);
        if (hits.length && !line.allergyChecked) throw Errors.conflict(`The patient has a recorded allergy to ${[...new Set(hits.map((x) => x.allergen))].join(', ')}. Check with the doctor before giving ${toMedicineView(med).label}`, 'ALLERGY_CONFLICT');
        if (hits.length) allergyChecked++;
        const balances = await tx.stockBalance.findMany({ where: { warehouseId: d.warehouseId, batch: { medicineId: med.id } }, include: { batch: true } });
        // FEFO over every usable batch; each step re-reads free stock under a row lock.
        const order = fefoPlan(balances.map((b) => ({ batchId: b.batchId, expiryDate: b.batch.expiryDate, available: b.quantity })), Number.MAX_SAFE_INTEGER, today);
        let got = 0;
        for (const step of order) {
          if (got >= line.quantity) break;
          const took = await reserveUpTo(tx, d.warehouseId, step.batchId, line.quantity - got);
          if (took === 0) continue;
          const batch = balances.find((b) => b.batchId === step.batchId)!.batch;
          await tx.dispensationAllocation.create({ data: { itemId: item.id, batchId: step.batchId, quantity: took, unitPrice: batch.sellingPrice } });
          got += took;
        }
        const status = got === 0 ? 'UNAVAILABLE' : got < line.quantity ? 'SHORT' : 'READY';
        if (status !== 'READY') short++;
        await tx.dispensationItem.update({ where: { id: item.id }, data: { medicineId: med.id, quantityRequested: line.quantity, quantityReserved: got, status, note: line.note ?? null } });
      }
      await tx.dispensation.update({ where: { id }, data: { status: 'READY', preparedById: staffId, readyAt: new Date() } });
      await clinicalEvent(this.audit, tx, ctx, 'pharmacy.prepared', 'Dispensation', id, { dispenseNumber: d.dispenseNumber, shortLines: short, ...(allergyChecked ? { allergyChecked } : {}) }, { eventType: 'pharmacy.medicine.ready', payload: { dispensationId: id, patientId: d.patientId, token: d.tokenNumber } });
      return toDispensationView(await this.load(tx, ctx, id));
    });
  }

  /** Hands the reserved medicines over. Expired-since-preparation batches stop the hand-over. */
  async dispense(ctx: ClinicalCtx, id: string, input: DispenseInput = {}) {
    requireAny(ctx, 'pharmacy.dispense');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(this.prisma, hospitalId);
    return this.prisma.$transaction(async (tx) => {
      const d = await this.load(tx, ctx, id);
      const n = await tx.dispensation.updateMany({ where: { id, status: 'READY' }, data: { status: 'DISPENSED', dispensedById: staffId, dispensedAt: new Date() } });
      if (n.count !== 1) throw Errors.conflict('Prepare the medicines before handing them over', 'INVALID_STATUS_TRANSITION');
      let units = 0;
      for (const item of d.items) {
        const live = item.allocations.filter((a) => !a.released && !a.dispensed);
        for (const a of live) {
          if (isExpired(a.batch.expiryDate, today)) throw Errors.conflict(`Batch ${a.batch.batchNumber} expired after preparation; prepare again`, 'BATCH_EXPIRED');
          await moveStock(tx, { hospitalId, warehouseId: d.warehouseId, batchId: a.batchId, medicineId: a.batch.medicineId, type: 'DISPENSE', quantity: -a.quantity, fromReserved: a.quantity, referenceType: 'Dispensation', referenceId: d.id, staffId });
          await tx.dispensationAllocation.update({ where: { id: a.id }, data: { dispensed: true } });
        }
        const given = live.reduce((s, a) => s + a.quantity, 0);
        units += given;
        if (given > 0) await tx.dispensationItem.update({ where: { id: item.id }, data: { quantityDispensed: given, quantityReserved: 0, status: item.status === 'SHORT' ? 'SHORT' : 'DISPENSED' } });
      }
      if (units === 0) throw Errors.conflict('Nothing was prepared to hand over', 'NOTHING_TO_DISPENSE');
      await clinicalEvent(this.audit, tx, ctx, 'pharmacy.dispensed', 'Dispensation', id, { dispenseNumber: d.dispenseNumber, units, ...input }, { eventType: 'pharmacy.dispensed', payload: { dispensationId: id, patientId: d.patientId } });
      return toDispensationView(await this.load(tx, ctx, id));
    });
  }

  async cancel(ctx: ClinicalCtx, id: string, reason: string) {
    requireAny(ctx, 'pharmacy.token.manage');
    requireStaff(ctx);
    return this.prisma.$transaction((tx) => this.cancelInTx(tx, ctx, id, reason));
  }

  private async cancelInTx(tx: Tx, ctx: ClinicalCtx, id: string, reason: string) {
    await tx.$executeRaw`SELECT 1 FROM "dispensations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const d = await this.load(tx, ctx, id);
    const n = await tx.dispensation.updateMany({ where: { id, status: { in: ['QUEUED', 'READY'] } }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason } });
    if (n.count !== 1) throw Errors.conflict('Medicines already handed over cannot be cancelled here', 'INVALID_STATUS_TRANSITION');
    await this.releaseAll(tx, d);
    await clinicalEvent(this.audit, tx, ctx, 'pharmacy.cancelled', 'Dispensation', id, { dispenseNumber: d.dispenseNumber });
    return toDispensationView(await this.load(tx, ctx, id));
  }

  /** Patient portal: medicine status per prescription, without stock or price internals. */
  async portalMedicines(patientId: string) {
    const rows = await this.prisma.dispensation.findMany({
      where: { patientId },
      include: { hospital: { select: { name: true } }, prescription: { select: { prescriptionNumber: true } }, items: { include: { prescriptionItem: { select: { medicineName: true, strength: true, sortOrder: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const LABEL: Record<string, string> = { QUEUED: 'Waiting at the pharmacy', READY: 'Ready to collect', DISPENSED: 'Collected', CANCELLED: 'Cancelled' };
    return rows.map((d) => ({
      id: d.id,
      token: d.tokenNumber,
      tokenDate: dateStr(d.tokenDate),
      status: d.status,
      statusLabel: LABEL[d.status],
      hospital: d.hospital.name,
      prescriptionNumber: d.prescription.prescriptionNumber,
      readyAt: d.readyAt?.toISOString() ?? null,
      dispensedAt: d.dispensedAt?.toISOString() ?? null,
      items: d.items
        .sort((a, b) => a.prescriptionItem.sortOrder - b.prescriptionItem.sortOrder)
        .map((i) => ({ name: [i.prescriptionItem.medicineName, i.prescriptionItem.strength].filter(Boolean).join(' '), status: i.status, quantityDispensed: i.quantityDispensed, quantityRequested: i.quantityRequested })),
    }));
  }
}
