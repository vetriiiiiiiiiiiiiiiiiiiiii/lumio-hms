import { Injectable } from '@nestjs/common';
import { nextReadableId, Prisma, type InvoiceItemSource } from '@lumio/db';
import type {
  AddInvoiceItemInput,
  BillableServiceInput,
  BillableServiceQuery,
  BillableServiceUpdateInput,
  CloseSessionInput,
  CreateInvoiceInput,
  DailyReportQuery,
  InvoiceDiscountInput,
  InvoiceQuery,
  OpenSessionInput,
  PaymentInput,
  RefundInput,
} from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { journeysFor } from '../clinical/journey';
import { clinicalEvent } from '../clinical/events';
import { has, num, requireAny, requireStaff, type ClinicalCtx, type Db, type Tx } from '../clinical/context';
import { bedDays } from '../ipd/admissions.service';
import { hospitalToday, toMedicineView } from '../pharmacy/inventory.service';
import { lineAmounts, paise, rupees, zonedDayRange } from './money';
import { RazorpayClient } from '../payments/razorpay.client';
import { gatewayDown } from '../payments/online-payments.service';

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;

const INVOICE_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true } },
  visit: { select: { id: true, visitNumber: true } },
  hospital: { select: { name: true, addressLine1: true, city: true, state: true, phone: true } },
  createdBy: PERSON,
  finalizedBy: PERSON,
  cancelledBy: PERSON,
  items: { orderBy: { createdAt: 'asc' }, include: { discountApprovedBy: PERSON } },
  payments: { orderBy: { receivedAt: 'asc' }, include: { receivedBy: PERSON, refunds: { select: { amount: true } } } },
  refunds: { orderBy: { createdAt: 'asc' }, include: { processedBy: PERSON } },
} satisfies Prisma.InvoiceInclude;
type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>;

export function toInvoiceView(i: InvoiceRow) {
  const total = num(i.total)!;
  const paid = num(i.amountPaid)!;
  const refunded = num(i.amountRefunded)!;
  return {
    id: i.id,
    invoiceNumber: i.invoiceNumber,
    status: i.status,
    hospital: i.hospital,
    patient: i.patient,
    visit: i.visit,
    subtotal: num(i.subtotal)!,
    discountTotal: num(i.discountTotal)!,
    taxTotal: num(i.taxTotal)!,
    total,
    amountPaid: paid,
    amountRefunded: refunded,
    balance: rupees(paise(total) - paise(paid) + paise(refunded)),
    notes: i.notes,
    createdBy: i.createdBy.user.fullName,
    createdAt: i.createdAt.toISOString(),
    finalizedBy: i.finalizedBy?.user.fullName ?? null,
    finalizedAt: i.finalizedAt?.toISOString() ?? null,
    cancelledBy: i.cancelledBy?.user.fullName ?? null,
    cancelledAt: i.cancelledAt?.toISOString() ?? null,
    cancelReason: i.cancelReason,
    items: i.items.map((x) => ({
      id: x.id,
      sourceType: x.sourceType,
      sourceId: x.sourceId,
      description: x.description,
      quantity: num(x.quantity)!,
      unitPrice: num(x.unitPrice)!,
      discount: num(x.discount)!,
      discountReason: x.discountReason,
      discountApprovedBy: x.discountApprovedBy?.user.fullName ?? null,
      taxRatePercent: num(x.taxRatePercent)!,
      taxAmount: num(x.taxAmount)!,
      lineTotal: num(x.lineTotal)!,
    })),
    payments: i.payments.map((p) => ({
      id: p.id,
      receiptNumber: p.receiptNumber,
      amount: num(p.amount)!,
      refunded: p.refunds.reduce((s, r) => s + Number(r.amount), 0),
      method: p.method,
      reference: p.reference,
      receivedBy: p.receivedBy?.user.fullName ?? 'Online payment',
      online: Boolean(p.gatewayPaymentId),
      receivedAt: p.receivedAt.toISOString(),
    })),
    refunds: i.refunds.map((r) => ({ id: r.id, refundNumber: r.refundNumber, paymentId: r.paymentId, amount: num(r.amount)!, method: r.method, reason: r.reason, processedBy: r.processedBy.user.fullName, at: r.createdAt.toISOString() })),
  };
}

interface Charge {
  sourceType: InvoiceItemSource;
  sourceId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRatePercent: number;
}

/**
 * One billing engine for OPD, lab, radiology and pharmacy. Lines carry price snapshots; finalized
 * invoices are frozen (DB trigger); payments and refunds are append-only and idempotent per key.
 * Payment status never blocks clinical work (W17).
 */
@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly razorpay: RazorpayClient,
  ) {}

  // ───────────── Service catalogue ─────────────

  async listServices(ctx: ClinicalCtx, q: BillableServiceQuery) {
    requireAny(ctx, 'billing.invoice.read', 'billing.invoice.create', 'hospital.settings.manage');
    const rows = await this.prisma.billableService.findMany({
      where: { hospitalId: ctx.scope.hospitalId, ...(q.includeInactive && has(ctx, 'hospital.settings.manage') ? {} : { isActive: true }), ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}) },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
    return rows.map((s) => ({ id: s.id, code: s.code, name: s.name, category: s.category, price: num(s.price)!, taxRatePercent: num(s.taxRatePercent)!, isActive: s.isActive }));
  }

  async createService(ctx: ClinicalCtx, input: BillableServiceInput) {
    requireAny(ctx, 'hospital.settings.manage');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.billableService.create({ data: { ...input, hospitalId: ctx.scope.hospitalId } });
        await clinicalEvent(this.audit, tx, ctx, 'billing.service.created', 'BillableService', s.id, { code: s.code, price: input.price });
        return { id: s.id, code: s.code, name: s.name, category: s.category, price: num(s.price)!, taxRatePercent: num(s.taxRatePercent)!, isActive: s.isActive };
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A service with this code already exists', 'CODE_TAKEN');
      throw e;
    }
  }

  async updateService(ctx: ClinicalCtx, id: string, input: BillableServiceUpdateInput) {
    requireAny(ctx, 'hospital.settings.manage');
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.billableService.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!before) throw Errors.notFound('Service');
      const s = await tx.billableService.update({ where: { id }, data: input });
      await clinicalEvent(this.audit, tx, ctx, 'billing.service.updated', 'BillableService', id, { fields: Object.keys(input).join(','), ...(input.price !== undefined ? { priceFrom: num(before.price), priceTo: input.price } : {}) });
      return { id: s.id, code: s.code, name: s.name, category: s.category, price: num(s.price)!, taxRatePercent: num(s.taxRatePercent)!, isActive: s.isActive };
    });
  }

  // ───────────── Charges and invoices ─────────────

  /** Everything recorded for a visit that is not on a live invoice yet. */
  async unbilledCharges(db: Db, hospitalId: string, visitId: string): Promise<Charge[]> {
    const found = (await this.unbilledByVisit(db, hospitalId, [visitId])).get(visitId);
    if (!found) throw Errors.notFound('Visit');
    return found;
  }

  /** Unbilled charges of several visits in one pass; visits of another hospital are left out. */
  private async unbilledByVisit(db: Db, hospitalId: string, visitIds: string[]): Promise<Map<string, Charge[]>> {
    const visits = await db.visit.findMany({ where: { id: { in: visitIds }, hospitalId }, include: { doctor: { include: { user: { select: { fullName: true } }, doctorProfile: { select: { consultationFee: true } } } } } });
    const out = new Map<string, Charge[]>(visits.map((v) => [v.id, []]));
    const add = (visitId: string | null, c: Charge) => (visitId ? out.get(visitId)?.push(c) : undefined);
    const inVisits = { in: [...out.keys()] };
    for (const visit of visits) {
      const fee = num(visit.doctor.doctorProfile?.consultationFee);
      // Inpatient visits are billed for bed days (below) and services; the OPD consultation fee does not apply.
      if (visit.type === 'OPD' && fee && fee > 0) add(visit.id, { sourceType: 'CONSULTATION', sourceId: visit.id, description: `Consultation — ${visit.doctor.user.fullName}`, quantity: 1, unitPrice: fee, taxRatePercent: 0 });
    }
    const labItems = await db.labOrderItem.findMany({ where: { order: { visitId: inVisits, hospitalId }, status: { not: 'CANCELLED' } }, include: { order: { select: { orderNumber: true, visitId: true } } }, orderBy: { createdAt: 'asc' } });
    for (const l of labItems) add(l.order.visitId, { sourceType: 'LAB_TEST', sourceId: l.id, description: `Lab: ${l.testName} (${l.order.orderNumber})`, quantity: 1, unitPrice: num(l.priceSnapshot)!, taxRatePercent: 0 });
    const scans = await db.radiologyOrder.findMany({ where: { visitId: inVisits, hospitalId, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' } });
    for (const r of scans) add(r.visitId, { sourceType: 'RADIOLOGY', sourceId: r.id, description: `Imaging: ${r.serviceName} (${r.orderNumber})`, quantity: 1, unitPrice: num(r.priceSnapshot)!, taxRatePercent: 0 });
    const meds = await db.dispensationAllocation.findMany({
      where: { dispensed: true, item: { dispensation: { visitId: inVisits, hospitalId } } },
      include: { batch: { include: { medicine: true } }, item: { select: { dispensation: { select: { visitId: true } } } } },
    });
    for (const a of meds) {
      add(a.item.dispensation.visitId, { sourceType: 'MEDICINE', sourceId: a.id, description: `${toMedicineView(a.batch.medicine).label} · batch ${a.batch.batchNumber}`, quantity: a.quantity, unitPrice: num(a.unitPrice)!, taxRatePercent: num(a.batch.medicine.taxRatePercent)! });
    }
    // Bed stays that have ended (on transfer or discharge), at the ward rate copied when the stay began.
    const stays = await db.bedAllocation.findMany({ where: { endAt: { not: null }, admission: { visitId: inVisits, hospitalId } }, include: { admission: { select: { visitId: true } }, bed: { include: { ward: { select: { name: true } } } } }, orderBy: { startAt: 'asc' } });
    for (const b of stays) {
      const days = bedDays(b.startAt, b.endAt!);
      add(b.admission.visitId, { sourceType: 'BED', sourceId: b.id, description: `Bed ${b.bed.code}, ${b.bed.ward.name} · ${b.startAt.toISOString().slice(0, 10)} to ${b.endAt!.toISOString().slice(0, 10)}`, quantity: days, unitPrice: num(b.dailyRate)!, taxRatePercent: 0 });
    }
    const billed = await db.invoiceItem.findMany({ where: { active: true, sourceId: { in: [...out.values()].flat().map((c) => c.sourceId) } }, select: { sourceType: true, sourceId: true } });
    const taken = new Set(billed.map((b) => `${b.sourceType}:${b.sourceId}`));
    for (const [id, charges] of out) out.set(id, charges.filter((c) => !taken.has(`${c.sourceType}:${c.sourceId}`)));
    return out;
  }

  /** Today's outpatients who still owe something: not billed yet, on a draft, or a finalized bill with a balance. */
  async dueToday(ctx: ClinicalCtx) {
    requireAny(ctx, 'billing.invoice.read');
    const hospitalId = ctx.scope.hospitalId;
    const today = await hospitalToday(this.prisma, hospitalId);
    const visits = await this.prisma.visit.findMany({
      where: { hospitalId, type: 'OPD', status: { not: 'CANCELLED' }, queueDate: new Date(`${today}T00:00:00Z`) },
      orderBy: { checkedInAt: 'asc' },
      select: {
        id: true,
        visitNumber: true,
        tokenNumber: true,
        status: true,
        patient: { select: { id: true, globalPatientId: true, fullName: true } },
        doctor: { select: { user: { select: { fullName: true } } } },
        invoices: { where: { status: { not: 'CANCELLED' } }, select: { id: true, status: true, total: true, amountPaid: true, amountRefunded: true } },
      },
    });
    const ids = visits.map((v) => v.id);
    const [charges, journeys] = await Promise.all([this.unbilledByVisit(this.prisma, hospitalId, ids), journeysFor(this.prisma, ids)]);
    const items = visits.map((v) => {
      const unbilled = (charges.get(v.id) ?? []).reduce((s, c) => s + paise(lineAmounts(c.quantity, c.unitPrice, 0, c.taxRatePercent).lineTotal), 0);
      const owed = v.invoices.reduce((s, i) => s + paise(num(i.total)!) - paise(num(i.amountPaid)!) + paise(num(i.amountRefunded)!), 0);
      return {
        visitId: v.id,
        visitNumber: v.visitNumber,
        tokenNumber: v.tokenNumber,
        patient: v.patient,
        doctor: v.doctor.user.fullName,
        journey: journeys.get(v.id) ?? null,
        unbilled: rupees(unbilled),
        onInvoices: rupees(owed),
        due: rupees(unbilled + owed),
        draftInvoiceId: v.invoices.find((i) => i.status === 'DRAFT')?.id ?? null,
        openInvoiceId: v.invoices.find((i) => i.status === 'FINALIZED' && paise(num(i.total)!) - paise(num(i.amountPaid)!) + paise(num(i.amountRefunded)!) > 0)?.id ?? null,
      };
    });
    return { date: today, items: items.filter((i) => i.due > 0) };
  }

  async visitCharges(ctx: ClinicalCtx, visitId: string) {
    requireAny(ctx, 'billing.invoice.read', 'billing.invoice.create');
    const charges = await this.unbilledCharges(this.prisma, ctx.scope.hospitalId, visitId);
    return { visitId, charges: charges.map((c) => ({ ...c, ...lineAmounts(c.quantity, c.unitPrice, 0, c.taxRatePercent) })) };
  }

  /** A patient's recent visits at this hospital, with how much is still unbilled on each. */
  async patientVisits(ctx: ClinicalCtx, patientId: string) {
    requireAny(ctx, 'billing.invoice.read', 'billing.invoice.create');
    const visits = await this.prisma.visit.findMany({
      where: { hospitalId: ctx.scope.hospitalId, patientId },
      orderBy: { checkedInAt: 'desc' },
      take: 20,
      select: { id: true, visitNumber: true, checkedInAt: true, doctor: { select: { user: { select: { fullName: true } } } }, invoices: { where: { status: { not: 'CANCELLED' } }, select: { id: true, invoiceNumber: true, status: true } } },
    });
    return Promise.all(
      visits.map(async (v) => {
        const charges = await this.unbilledCharges(this.prisma, ctx.scope.hospitalId, v.id);
        return {
          id: v.id,
          visitNumber: v.visitNumber,
          checkedInAt: v.checkedInAt.toISOString(),
          doctor: v.doctor.user.fullName,
          invoices: v.invoices,
          unbilledLines: charges.length,
          unbilledAmount: rupees(charges.reduce((sum, c) => sum + paise(lineAmounts(c.quantity, c.unitPrice, 0, c.taxRatePercent).lineTotal), 0)),
        };
      }),
    );
  }

  private async load(db: Db, ctx: ClinicalCtx, id: string) {
    const i = await db.invoice.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: INVOICE_INCLUDE });
    if (!i) throw Errors.notFound('Invoice');
    return i;
  }

  private async addLines(tx: Tx, invoiceId: string, charges: Charge[]) {
    for (const c of charges) {
      const a = lineAmounts(c.quantity, c.unitPrice, 0, c.taxRatePercent);
      try {
        await tx.invoiceItem.create({ data: { invoiceId, sourceType: c.sourceType, sourceId: c.sourceId, description: c.description, quantity: c.quantity, unitPrice: c.unitPrice, taxRatePercent: c.taxRatePercent, taxAmount: a.taxAmount, lineTotal: a.lineTotal } });
      } catch (e) {
        if (isUnique(e)) throw Errors.conflict('Part of this visit was billed on another invoice at the same moment; reload', 'ALREADY_BILLED');
        throw e;
      }
    }
  }

  /** Recomputes the invoice totals from its lines (draft only; the trigger freezes finalized ones). */
  private async recalc(tx: Tx, invoiceId: string) {
    const items = await tx.invoiceItem.findMany({ where: { invoiceId } });
    let gross = 0;
    let discount = 0;
    let tax = 0;
    let total = 0;
    for (const x of items) {
      gross += paise(Number(x.quantity) * Number(x.unitPrice));
      discount += paise(Number(x.discount));
      tax += paise(Number(x.taxAmount));
      total += paise(Number(x.lineTotal));
    }
    await tx.invoice.update({ where: { id: invoiceId }, data: { subtotal: rupees(gross), discountTotal: rupees(discount), taxTotal: rupees(tax), total: rupees(total) } });
  }

  async create(ctx: ClinicalCtx, input: CreateInvoiceInput) {
    requireAny(ctx, 'billing.invoice.create');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const patient = await tx.patient.findUnique({ where: { id: input.patientId }, select: { id: true, status: true } });
        if (!patient) throw Errors.notFound('Patient');
        if (patient.status === 'MERGED') throw Errors.conflict('This patient record was merged into another', 'PATIENT_MERGED');
        if (input.visitId) {
          const v = await tx.visit.findFirst({ where: { id: input.visitId, hospitalId }, select: { patientId: true } });
          if (!v) throw Errors.notFound('Visit');
          if (v.patientId !== patient.id) throw Errors.badRequest('This visit belongs to another patient', 'VISIT_PATIENT_MISMATCH');
        }
        const invoiceNumber = await nextReadableId(tx, 'INVOICE');
        const inv = await tx.invoice.create({ data: { invoiceNumber, hospitalId, patientId: patient.id, visitId: input.visitId ?? null, notes: input.notes ?? null, createdById: staffId } });
        if (input.visitId && input.includeVisitCharges) await this.addLines(tx, inv.id, await this.unbilledCharges(tx, hospitalId, input.visitId));
        await this.recalc(tx, inv.id);
        await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.drafted', 'Invoice', inv.id, { invoiceNumber, visitId: input.visitId ?? null });
        return toInvoiceView(await this.load(tx, ctx, inv.id));
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('This visit already has a draft invoice; continue that one', 'DRAFT_EXISTS');
      throw e;
    }
  }

  private async draft(tx: Tx, ctx: ClinicalCtx, id: string) {
    const i = await this.load(tx, ctx, id);
    if (i.status !== 'DRAFT') throw Errors.conflict('Only a draft invoice can be changed', 'INVOICE_NOT_DRAFT');
    await tx.$executeRaw`SELECT 1 FROM "invoices" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return i;
  }

  async pullVisitCharges(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'billing.invoice.create');
    return this.prisma.$transaction(async (tx) => {
      const i = await this.draft(tx, ctx, id);
      if (!i.visitId) throw Errors.badRequest('This invoice is not linked to a visit', 'NO_VISIT');
      const charges = await this.unbilledCharges(tx, ctx.scope.hospitalId, i.visitId);
      await this.addLines(tx, id, charges);
      await this.recalc(tx, id);
      if (charges.length) await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.charges_added', 'Invoice', id, { lines: charges.length });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  async addService(ctx: ClinicalCtx, id: string, input: AddInvoiceItemInput) {
    requireAny(ctx, 'billing.invoice.create');
    return this.prisma.$transaction(async (tx) => {
      await this.draft(tx, ctx, id);
      const s = await tx.billableService.findFirst({ where: { id: input.serviceId, hospitalId: ctx.scope.hospitalId, isActive: true } });
      if (!s) throw Errors.badRequest('Choose an active service of this hospital', 'SERVICE_NOT_AVAILABLE');
      await this.addLines(tx, id, [{ sourceType: 'SERVICE', sourceId: s.id, description: s.name, quantity: input.quantity, unitPrice: num(s.price)!, taxRatePercent: num(s.taxRatePercent)! }]);
      await this.recalc(tx, id);
      await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.item_added', 'Invoice', id, { serviceId: s.id });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  async removeItem(ctx: ClinicalCtx, id: string, itemId: string) {
    requireAny(ctx, 'billing.invoice.create');
    return this.prisma.$transaction(async (tx) => {
      const i = await this.draft(tx, ctx, id);
      const item = i.items.find((x) => x.id === itemId);
      if (!item) throw Errors.notFound('Invoice line');
      await tx.invoiceItem.delete({ where: { id: itemId } });
      await this.recalc(tx, id);
      await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.item_removed', 'Invoice', id, { sourceType: item.sourceType, description: item.description.slice(0, 80) });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  /** Discounts are approved by the person applying them, who must hold billing.discount.approve. */
  async discount(ctx: ClinicalCtx, id: string, itemId: string, input: InvoiceDiscountInput) {
    requireAny(ctx, 'billing.discount.approve');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const i = await this.draft(tx, ctx, id);
      const item = i.items.find((x) => x.id === itemId);
      if (!item) throw Errors.notFound('Invoice line');
      const gross = Number(item.quantity) * Number(item.unitPrice);
      if (paise(input.discount) > paise(gross)) throw Errors.badRequest('The discount cannot exceed the line amount', 'DISCOUNT_TOO_LARGE');
      const a = lineAmounts(Number(item.quantity), Number(item.unitPrice), input.discount, Number(item.taxRatePercent));
      await tx.invoiceItem.update({
        where: { id: itemId },
        data: { discount: input.discount, discountReason: input.discount ? input.reason! : null, discountApprovedById: input.discount ? staffId : null, taxAmount: a.taxAmount, lineTotal: a.lineTotal },
      });
      await this.recalc(tx, id);
      await clinicalEvent(this.audit, tx, ctx, 'billing.discount.applied', 'Invoice', id, { itemId, discount: input.discount, from: num(item.discount) });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  async finalize(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'billing.invoice.create');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const i = await this.draft(tx, ctx, id);
      if (i.items.length === 0) throw Errors.conflict('Add at least one line before finalizing', 'EMPTY_INVOICE');
      await this.recalc(tx, id);
      await tx.invoice.update({ where: { id }, data: { status: 'FINALIZED', finalizedById: staffId, finalizedAt: new Date() } });
      await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.finalized', 'Invoice', id, { invoiceNumber: i.invoiceNumber }, { eventType: 'billing.invoice.created', payload: { invoiceId: id, patientId: i.patientId } });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  /** Drafts are cancelled by billing staff; a finalized invoice only with refund rights and nothing held. */
  async cancel(ctx: ClinicalCtx, id: string, reason: string) {
    requireAny(ctx, 'billing.invoice.create');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const i = await this.load(tx, ctx, id);
      if (i.status === 'CANCELLED') throw Errors.conflict('This invoice is already cancelled', 'INVALID_STATUS_TRANSITION');
      if (i.status === 'FINALIZED') {
        requireAny(ctx, 'billing.refund.process');
        if (paise(Number(i.amountPaid)) !== paise(Number(i.amountRefunded))) throw Errors.conflict('Refund the payments before cancelling this invoice', 'PAYMENTS_HELD');
      }
      await tx.invoice.update({ where: { id }, data: { status: 'CANCELLED', cancelledById: staffId, cancelledAt: new Date(), cancelReason: reason } });
      // Release the billed records so they can go on a corrected invoice.
      await tx.invoiceItem.updateMany({ where: { invoiceId: id }, data: { active: false } });
      await clinicalEvent(this.audit, tx, ctx, 'billing.invoice.cancelled', 'Invoice', id, { invoiceNumber: i.invoiceNumber, wasFinalized: i.status === 'FINALIZED' });
      return toInvoiceView(await this.load(tx, ctx, id));
    });
  }

  async get(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'billing.invoice.read');
    return toInvoiceView(await this.load(this.prisma, ctx, id));
  }

  async list(ctx: ClinicalCtx, q: InvoiceQuery) {
    requireAny(ctx, 'billing.invoice.read');
    const tz = (await this.prisma.hospital.findUniqueOrThrow({ where: { id: ctx.scope.hospitalId }, select: { timezone: true } })).timezone;
    const from = q.from ? zonedDayRange(q.from, tz).start : undefined;
    const to = q.to ? zonedDayRange(q.to, tz).end : undefined;
    const where: Prisma.InvoiceWhereInput = {
      hospitalId: ctx.scope.hospitalId,
      ...(q.status === 'all' ? {} : q.status === 'unpaid' ? { status: 'FINALIZED' } : { status: q.status }),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      ...(q.q ? { OR: [{ invoiceNumber: { contains: q.q.toUpperCase() } }, { patient: { fullName: { contains: q.q, mode: 'insensitive' } } }, { patient: { globalPatientId: { contains: q.q.toUpperCase() } } }] } : {}),
    };
    const rows = await this.prisma.invoice.findMany({ where, include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, visit: { select: { visitNumber: true } } }, orderBy: { createdAt: 'desc' }, take: q.status === 'unpaid' ? 500 : q.limit });
    const mapped = rows.map((i) => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      status: i.status,
      patient: i.patient,
      visitNumber: i.visit?.visitNumber ?? null,
      total: num(i.total)!,
      amountPaid: num(i.amountPaid)!,
      amountRefunded: num(i.amountRefunded)!,
      balance: rupees(paise(Number(i.total)) - paise(Number(i.amountPaid)) + paise(Number(i.amountRefunded))),
      createdAt: i.createdAt.toISOString(),
      finalizedAt: i.finalizedAt?.toISOString() ?? null,
    }));
    return q.status === 'unpaid' ? mapped.filter((i) => i.balance > 0).slice(0, q.limit) : mapped;
  }

  // ───────────── Payments and refunds ─────────────

  private async openSession(db: Db, hospitalId: string, staffId: string) {
    return db.cashierSession.findFirst({ where: { hospitalId, staffId, closedAt: null } });
  }

  /**
   * Records a payment once per idempotency key. A retry with the same key and the same details
   * returns the first payment; the same key with different details is refused.
   */
  async pay(ctx: ClinicalCtx, id: string, input: PaymentInput) {
    requireAny(ctx, 'billing.payment.receive');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const replay = async () => {
      const p = await this.prisma.payment.findUnique({ where: { hospitalId_idempotencyKey: { hospitalId, idempotencyKey: input.idempotencyKey } } });
      if (!p) return null;
      if (p.invoiceId !== id || paise(Number(p.amount)) !== paise(input.amount) || p.method !== input.method) throw Errors.conflict('This idempotency key was already used for a different payment', 'IDEMPOTENCY_KEY_REUSED');
      return { replayed: true, paymentId: p.id, receiptNumber: p.receiptNumber, invoice: toInvoiceView(await this.load(this.prisma, ctx, id)) };
    };
    const first = await replay();
    if (first) return first;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "invoices" WHERE "id" = ${id}::uuid AND "hospitalId" = ${hospitalId}::uuid FOR UPDATE`;
        const i = await this.load(tx, ctx, id);
        if (i.status !== 'FINALIZED') throw Errors.conflict('Finalize the invoice before taking payment', 'INVOICE_NOT_FINALIZED');
        const balance = paise(Number(i.total)) - paise(Number(i.amountPaid)) + paise(Number(i.amountRefunded));
        if (paise(input.amount) > balance) throw Errors.badRequest(`The balance due is ₹${rupees(balance).toFixed(2)}`, 'OVERPAYMENT');
        const session = await this.openSession(tx, hospitalId, staffId);
        if (input.method === 'CASH' && !session) throw Errors.conflict('Open a cashier session before taking cash', 'NO_OPEN_SESSION');
        const receiptNumber = await nextReadableId(tx, 'PAYMENT_RECEIPT');
        const p = await tx.payment.create({
          data: { receiptNumber, hospitalId, invoiceId: id, patientId: i.patientId, amount: input.amount, method: input.method, reference: input.reference ?? null, idempotencyKey: input.idempotencyKey, cashierSessionId: session?.id ?? null, receivedById: staffId },
        });
        await tx.invoice.update({ where: { id }, data: { amountPaid: rupees(paise(Number(i.amountPaid)) + paise(input.amount)) } });
        await clinicalEvent(this.audit, tx, ctx, 'billing.payment.received', 'Payment', p.id, { invoiceId: id, receiptNumber, amount: input.amount, method: input.method }, { eventType: 'billing.payment.received', payload: { paymentId: p.id, invoiceId: id, patientId: i.patientId } });
        return { replayed: false, paymentId: p.id, receiptNumber, invoice: toInvoiceView(await this.load(tx, ctx, id)) };
      });
    } catch (e) {
      // Two identical requests raced: the loser returns the winner's result.
      if (isUnique(e)) {
        const again = await replay();
        if (again) return again;
      }
      throw e;
    }
  }

  async refund(ctx: ClinicalCtx, id: string, input: RefundInput) {
    requireAny(ctx, 'billing.refund.process');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const replay = async () => {
      const r = await this.prisma.refund.findUnique({ where: { hospitalId_idempotencyKey: { hospitalId, idempotencyKey: input.idempotencyKey } } });
      if (!r) return null;
      if (r.paymentId !== input.paymentId || paise(Number(r.amount)) !== paise(input.amount)) throw Errors.conflict('This idempotency key was already used for a different refund', 'IDEMPOTENCY_KEY_REUSED');
      return { replayed: true, refundId: r.id, refundNumber: r.refundNumber, invoice: toInvoiceView(await this.load(this.prisma, ctx, id)) };
    };
    const first = await replay();
    if (first) return first;
    // Online payments are refunded through the gateway first, so the money really goes back; the
    // refund is then recorded with the gateway's refund id. A gateway failure records nothing.
    let gatewayRefundId: string | null = null;
    const source = await this.prisma.payment.findFirst({ where: { id: input.paymentId, invoiceId: id, hospitalId }, include: { gatewayPayment: true, refunds: { select: { amount: true } } } });
    if (source?.gatewayPayment) {
      const left = paise(Number(source.amount)) - source.refunds.reduce((s, r) => s + paise(Number(r.amount)), 0);
      if (paise(input.amount) > left) throw Errors.badRequest(`At most ₹${rupees(left).toFixed(2)} of this payment can be refunded`, 'REFUND_EXCEEDS_PAYMENT');
      try {
        gatewayRefundId = (await this.razorpay.refund(source.gatewayPayment.providerPaymentId!, paise(input.amount), { invoiceId: id, idempotencyKey: input.idempotencyKey })).id;
      } catch (e) {
        throw gatewayDown(e);
      }
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "invoices" WHERE "id" = ${id}::uuid AND "hospitalId" = ${hospitalId}::uuid FOR UPDATE`;
        const i = await this.load(tx, ctx, id);
        const p = i.payments.find((x) => x.id === input.paymentId);
        if (!p) throw Errors.badRequest('This payment is not on the invoice', 'PAYMENT_NOT_ON_INVOICE');
        const left = paise(Number(p.amount)) - p.refunds.reduce((s, r) => s + paise(Number(r.amount)), 0);
        if (paise(input.amount) > left) throw Errors.badRequest(`At most ₹${rupees(left).toFixed(2)} of this payment can be refunded`, 'REFUND_EXCEEDS_PAYMENT');
        const session = await this.openSession(tx, hospitalId, staffId);
        if (input.method === 'CASH' && !session && !gatewayRefundId) throw Errors.conflict('Open a cashier session before paying out cash', 'NO_OPEN_SESSION');
        const refundNumber = await nextReadableId(tx, 'REFUND');
        const r = await tx.refund.create({
          data: { refundNumber, hospitalId, invoiceId: id, paymentId: p.id, amount: input.amount, method: gatewayRefundId ? p.method : input.method, reason: input.reason, idempotencyKey: input.idempotencyKey, cashierSessionId: gatewayRefundId ? null : (session?.id ?? null), processedById: staffId, gatewayRefundId },
        });
        await tx.invoice.update({ where: { id }, data: { amountRefunded: rupees(paise(Number(i.amountRefunded)) + paise(input.amount)) } });
        await clinicalEvent(this.audit, tx, ctx, 'billing.refund.completed', 'Refund', r.id, { invoiceId: id, paymentId: p.id, refundNumber, amount: input.amount, method: r.method, gatewayRefundId }, { eventType: 'billing.refund.completed', payload: { refundId: r.id, invoiceId: id } });
        return { replayed: false, refundId: r.id, refundNumber, invoice: toInvoiceView(await this.load(tx, ctx, id)) };
      });
    } catch (e) {
      if (isUnique(e)) {
        const again = await replay();
        if (again) return again;
      }
      if (gatewayRefundId) {
        // The money went back through the gateway but the record failed: make it impossible to miss.
        await this.audit.record({ actorType: 'USER', actorUserId: ctx.auth.userId, action: 'billing.gateway_refund_unrecorded', entityType: 'Invoice', entityId: id, hospitalId, organizationId: ctx.scope.organizationId, metadata: { paymentId: input.paymentId, amount: input.amount, gatewayRefundId, error: (e as Error).message.slice(0, 200) } }).catch(() => undefined);
      }
      throw e;
    }
  }

  // ───────────── Cashier sessions and reports ─────────────

  private async sessionView(db: Db, s: Prisma.CashierSessionGetPayload<{ include: { staff: typeof PERSON } }>) {
    const [pay, ref] = await Promise.all([
      db.payment.groupBy({ by: ['method'], where: { cashierSessionId: s.id }, _sum: { amount: true }, _count: true }),
      db.refund.groupBy({ by: ['method'], where: { cashierSessionId: s.id }, _sum: { amount: true }, _count: true }),
    ]);
    const cashIn = paise(Number(pay.find((p) => p.method === 'CASH')?._sum.amount ?? 0));
    const cashOut = paise(Number(ref.find((p) => p.method === 'CASH')?._sum.amount ?? 0));
    return {
      id: s.id,
      staff: s.staff.user.fullName,
      staffId: s.staffId,
      openedAt: s.openedAt.toISOString(),
      openingFloat: num(s.openingFloat)!,
      closedAt: s.closedAt?.toISOString() ?? null,
      payments: pay.map((p) => ({ method: p.method, count: p._count, amount: num(p._sum.amount) ?? 0 })),
      refunds: ref.map((p) => ({ method: p.method, count: p._count, amount: num(p._sum.amount) ?? 0 })),
      expectedCash: s.closedAt ? num(s.expectedCash)! : rupees(paise(Number(s.openingFloat)) + cashIn - cashOut),
      countedCash: num(s.countedCash),
      variance: num(s.variance),
      notes: s.notes,
    };
  }

  async currentSession(ctx: ClinicalCtx) {
    requireAny(ctx, 'billing.payment.receive');
    const staffId = requireStaff(ctx);
    const s = await this.prisma.cashierSession.findFirst({ where: { hospitalId: ctx.scope.hospitalId, staffId, closedAt: null }, include: { staff: PERSON } });
    return { session: s ? await this.sessionView(this.prisma, s) : null };
  }

  async open(ctx: ClinicalCtx, input: OpenSessionInput) {
    requireAny(ctx, 'billing.payment.receive');
    const staffId = requireStaff(ctx);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.cashierSession.create({ data: { hospitalId: ctx.scope.hospitalId, staffId, openingFloat: input.openingFloat }, include: { staff: PERSON } });
        await clinicalEvent(this.audit, tx, ctx, 'billing.session.opened', 'CashierSession', s.id, { openingFloat: input.openingFloat });
        return this.sessionView(tx, s);
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('You already have an open cashier session', 'SESSION_ALREADY_OPEN');
      throw e;
    }
  }

  async close(ctx: ClinicalCtx, input: CloseSessionInput) {
    requireAny(ctx, 'billing.payment.receive');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.cashierSession.findFirst({ where: { hospitalId: ctx.scope.hospitalId, staffId, closedAt: null }, include: { staff: PERSON } });
      if (!s) throw Errors.conflict('You have no open cashier session', 'NO_OPEN_SESSION');
      await tx.$executeRaw`SELECT 1 FROM "cashier_sessions" WHERE "id" = ${s.id}::uuid FOR UPDATE`;
      const expected = (await this.sessionView(tx, s)).expectedCash;
      const variance = rupees(paise(input.countedCash) - paise(expected));
      const closed = await tx.cashierSession.update({ where: { id: s.id }, data: { closedAt: new Date(), expectedCash: expected, countedCash: input.countedCash, variance, notes: input.notes ?? null }, include: { staff: PERSON } });
      await clinicalEvent(this.audit, tx, ctx, 'billing.session.closed', 'CashierSession', s.id, { expected, counted: input.countedCash, variance });
      return this.sessionView(tx, closed);
    });
  }

  async sessions(ctx: ClinicalCtx, q: DailyReportQuery) {
    requireAny(ctx, 'billing.reconcile');
    const tz = (await this.prisma.hospital.findUniqueOrThrow({ where: { id: ctx.scope.hospitalId }, select: { timezone: true } })).timezone;
    const day = q.date ?? (await hospitalToday(this.prisma, ctx.scope.hospitalId));
    const { start, end } = zonedDayRange(day, tz);
    const rows = await this.prisma.cashierSession.findMany({ where: { hospitalId: ctx.scope.hospitalId, openedAt: { gte: start, lt: end } }, include: { staff: PERSON }, orderBy: { openedAt: 'asc' } });
    return Promise.all(rows.map((s) => this.sessionView(this.prisma, s)));
  }

  /** Daily collections for reconciliation: every figure comes from the payment and refund rows. */
  async dailyReport(ctx: ClinicalCtx, q: DailyReportQuery) {
    requireAny(ctx, 'billing.reconcile');
    const hospitalId = ctx.scope.hospitalId;
    const tz = (await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } })).timezone;
    const day = q.date ?? (await hospitalToday(this.prisma, hospitalId));
    const { start, end } = zonedDayRange(day, tz);
    const [payments, refunds, finalized, cancelled, outstanding] = await Promise.all([
      this.prisma.payment.groupBy({ by: ['method'], where: { hospitalId, receivedAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: true }),
      this.prisma.refund.groupBy({ by: ['method'], where: { hospitalId, createdAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: true }),
      this.prisma.invoice.aggregate({ where: { hospitalId, status: { in: ['FINALIZED', 'CANCELLED'] }, finalizedAt: { gte: start, lt: end } }, _sum: { total: true, discountTotal: true }, _count: true }),
      this.prisma.invoice.count({ where: { hospitalId, status: 'CANCELLED', cancelledAt: { gte: start, lt: end } } }),
      this.prisma.$queryRaw<{ amount: Prisma.Decimal | null; count: bigint }[]>`
        SELECT SUM("total" - "amountPaid" + "amountRefunded") AS amount, COUNT(*) AS count
          FROM "invoices" WHERE "hospitalId" = ${hospitalId}::uuid AND "status" = 'FINALIZED' AND "total" - "amountPaid" + "amountRefunded" > 0`,
    ]);
    const collected = payments.reduce((s, p) => s + paise(Number(p._sum.amount ?? 0)), 0);
    const refunded = refunds.reduce((s, p) => s + paise(Number(p._sum.amount ?? 0)), 0);
    return {
      date: day,
      payments: payments.map((p) => ({ method: p.method, count: p._count, amount: num(p._sum.amount) ?? 0 })),
      refunds: refunds.map((p) => ({ method: p.method, count: p._count, amount: num(p._sum.amount) ?? 0 })),
      collected: rupees(collected),
      refunded: rupees(refunded),
      net: rupees(collected - refunded),
      invoicesFinalized: finalized._count,
      invoicedAmount: num(finalized._sum.total) ?? 0,
      discountsGiven: num(finalized._sum.discountTotal) ?? 0,
      invoicesCancelled: cancelled,
      outstanding: { invoices: Number(outstanding[0]?.count ?? 0), amount: num(outstanding[0]?.amount) ?? 0 },
    };
  }

  // ───────────── Patient portal ─────────────

  async portalInvoices(patientId: string) {
    const rows = await this.prisma.invoice.findMany({ where: { patientId, status: { not: 'DRAFT' } }, include: INVOICE_INCLUDE, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((i) => {
      const v = toInvoiceView(i);
      return { ...v, createdBy: undefined, finalizedBy: undefined, cancelledBy: undefined, payments: v.payments.map((p) => ({ ...p, receivedBy: undefined })), refunds: v.refunds.map((r) => ({ ...r, processedBy: undefined })) };
    });
  }

  async portalInvoice(patientId: string, id: string) {
    const i = await this.prisma.invoice.findFirst({ where: { id, patientId, status: { not: 'DRAFT' } }, include: INVOICE_INCLUDE });
    if (!i) throw Errors.notFound('Invoice');
    const v = toInvoiceView(i);
    return { ...v, createdBy: undefined, finalizedBy: undefined, cancelledBy: undefined, items: v.items.map((x) => ({ ...x, discountApprovedBy: undefined })), payments: v.payments.map((p) => ({ ...p, receivedBy: undefined })), refunds: v.refunds.map((r) => ({ ...r, processedBy: undefined })) };
  }
}
