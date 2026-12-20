import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { nextReadableId, type GatewayPayment, type PaymentMethod, type Prisma } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import { paise, rupees } from '../billing/money';
import { AppException, Errors } from '../common/http/app-exception';
import type { ClientInfo, HospitalScope } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { RazorpayClient, RazorpayError, type RazorpayPayment } from './razorpay.client';

const METHOD: Record<string, PaymentMethod> = { upi: 'UPI', card: 'CARD', netbanking: 'BANK_TRANSFER' };
type Tx = Prisma.TransactionClient;

export type ApplyResult = { status: 'PAID'; paymentId: string; receiptNumber: string; replayed: boolean } | { status: 'NEEDS_REVIEW' | 'PENDING' | 'FAILED'; reason?: string };

/**
 * Online payment of invoices through Razorpay.
 *
 * The browser is never trusted. A payment is applied to an invoice only after the server has
 * checked the gateway's signature (checkout callback or webhook) AND the gateway itself reports the
 * payment captured for the right order and amount. Applying is idempotent: the checkout callback,
 * the webhook and retries of either all end in the same single Payment.
 */
@Injectable()
export class OnlinePaymentsService {
  private readonly log = new Logger(OnlinePaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly audit: AuditService,
  ) {}

  get available() {
    return this.razorpay.configured;
  }

  /** Patient: create a gateway order for what is still owed on one of their invoices. */
  async start(userId: string, patientId: string, invoiceId: string, client: ClientInfo) {
    if (!this.razorpay.configured) throw Errors.conflict('Online payment is not available yet. Please pay at the hospital counter.', 'ONLINE_PAYMENT_UNAVAILABLE');
    const inv = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, patientId },
      include: { hospital: { select: { name: true } }, patient: { select: { fullName: true, contacts: { where: { isPrimary: true }, select: { type: true, value: true } } } } },
    });
    if (!inv) throw Errors.notFound('Invoice');
    if (inv.status !== 'FINALIZED') throw Errors.conflict('This bill cannot be paid online', 'INVOICE_NOT_PAYABLE');
    const due = paise(Number(inv.total)) - paise(Number(inv.amountPaid)) + paise(Number(inv.amountRefunded));
    if (due <= 0) throw Errors.conflict('This bill is already paid', 'INVOICE_ALREADY_PAID');
    let order;
    try {
      order = await this.razorpay.createOrder(due, inv.invoiceNumber, { invoiceId: inv.id, hospitalId: inv.hospitalId });
    } catch (e) {
      throw gatewayDown(e);
    }
    const gp = await this.prisma.$transaction(async (tx) => {
      const row = await tx.gatewayPayment.create({
        data: { hospitalId: inv.hospitalId, invoiceId: inv.id, patientId, providerOrderId: order.id, amount: rupees(due), createdByUserId: userId },
      });
      await this.audit.record({ actorType: 'PATIENT', actorUserId: userId, action: 'billing.online_payment_started', entityType: 'GatewayPayment', entityId: row.id, hospitalId: inv.hospitalId, metadata: { invoiceId: inv.id, amount: rupees(due) }, ...client }, tx);
      return row;
    });
    const contact = (t: string) => inv.patient.contacts.find((c) => c.type === t)?.value;
    return {
      gatewayPaymentId: gp.id,
      keyId: this.razorpay.keyId,
      orderId: order.id,
      amountPaise: due,
      currency: 'INR',
      invoiceNumber: inv.invoiceNumber,
      hospitalName: inv.hospital.name,
      prefill: { name: inv.patient.fullName, email: contact('EMAIL') ?? null, contact: contact('PHONE') ?? null },
    };
  }

  /** Patient's browser after checkout: checked against the signature and the gateway, then applied. */
  async confirmFromCheckout(patientId: string, input: { orderId: string; paymentId: string; signature: string }, client: ClientInfo): Promise<ApplyResult> {
    const gp = await this.prisma.gatewayPayment.findFirst({ where: { providerOrderId: input.orderId, patientId } });
    if (!gp) throw Errors.notFound('Online payment');
    if (!this.razorpay.checkoutSignatureValid(input.orderId, input.paymentId, input.signature)) {
      await this.audit.record({ actorType: 'PATIENT', action: 'billing.online_payment_bad_signature', entityType: 'GatewayPayment', entityId: gp.id, hospitalId: gp.hospitalId, metadata: { orderId: input.orderId }, ...client });
      throw Errors.badRequest('The payment could not be verified', 'PAYMENT_SIGNATURE_INVALID');
    }
    let payment: RazorpayPayment;
    try {
      payment = await this.razorpay.fetchPayment(input.paymentId);
    } catch (e) {
      throw gatewayDown(e);
    }
    return this.apply(gp, payment, 'checkout');
  }

  /** Razorpay webhook (signed): the safety net when the browser closed before confirming. */
  async webhook(rawBody: Buffer | undefined, signature: string | undefined): Promise<{ ok: true; result?: string }> {
    if (!rawBody || !this.razorpay.webhookSignatureValid(rawBody, signature)) throw Errors.unauthorized('Invalid webhook signature', 'WEBHOOK_SIGNATURE_INVALID');
    const event = JSON.parse(rawBody.toString('utf8')) as { event?: string; payload?: { payment?: { entity?: RazorpayPayment } } };
    const entity = event.payload?.payment?.entity;
    if (!entity?.order_id) return { ok: true, result: 'ignored' };
    const gp = await this.prisma.gatewayPayment.findUnique({ where: { providerOrderId: entity.order_id } });
    if (!gp) return { ok: true, result: 'unknown order' };
    if (event.event === 'payment.failed') {
      await this.prisma.gatewayPayment.updateMany({ where: { id: gp.id, status: 'CREATED' }, data: { status: 'FAILED', failureReason: (entity.error_description ?? 'Payment failed').slice(0, 300), method: entity.method ?? null } });
      return { ok: true, result: 'failed' };
    }
    if (event.event === 'payment.captured' || event.event === 'order.paid' || event.event === 'payment.authorized') {
      return { ok: true, result: (await this.apply(gp, entity, 'webhook')).status };
    }
    return { ok: true, result: 'ignored' };
  }

  /** Staff: online payments at this hospital, e.g. the ones that need someone to look at them. */
  async list(scope: HospitalScope, status?: GatewayPayment['status']) {
    const rows = await this.prisma.gatewayPayment.findMany({
      where: { hospitalId: scope.hospitalId, ...(status ? { status } : {}) },
      include: { invoice: { select: { invoiceNumber: true } }, patient: { select: { fullName: true, globalPatientId: true } }, payment: { select: { receiptNumber: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((r) => ({
      id: r.id, status: r.status, amount: Number(r.amount), method: r.method, orderId: r.providerOrderId, paymentId: r.providerPaymentId,
      invoiceNumber: r.invoice.invoiceNumber, patient: r.patient, receiptNumber: r.payment?.receiptNumber ?? null,
      failureReason: r.failureReason, createdAt: r.createdAt.toISOString(), paidAt: r.paidAt?.toISOString() ?? null,
    }));
  }

  /** Applies a captured gateway payment to its invoice, once. */
  private async apply(gp: GatewayPayment, p: RazorpayPayment, via: 'checkout' | 'webhook'): Promise<ApplyResult> {
    const amount = paise(Number(gp.amount));
    if (p.order_id !== gp.providerOrderId || p.amount !== amount || p.currency !== 'INR') {
      this.log.error(`Gateway payment ${gp.id} does not match the order (order ${p.order_id}, amount ${p.amount} ${p.currency})`);
      throw Errors.badRequest('The payment does not match this bill', 'PAYMENT_MISMATCH');
    }
    if (p.status === 'failed') return { status: 'FAILED', reason: p.error_description ?? undefined };
    if (p.status === 'authorized') {
      // Accounts without automatic capture: capture now, then continue with what the gateway reports.
      try {
        p = await this.razorpay.capture(p.id, amount);
      } catch (e) {
        throw gatewayDown(e);
      }
    }
    if (p.status !== 'captured' && p.status !== 'refunded') return { status: 'PENDING' };

    return this.prisma.$transaction(async (tx) => {
      // One writer per invoice; also serializes the checkout callback against the webhook.
      await tx.$executeRaw`SELECT 1 FROM "invoices" WHERE "id" = ${gp.invoiceId}::uuid FOR UPDATE`;
      const cur = await tx.gatewayPayment.findUniqueOrThrow({ where: { id: gp.id }, include: { payment: true } });
      if (cur.providerPaymentId && cur.providerPaymentId !== p.id) {
        // A second successful payment for the same order: money taken twice.
        return this.review(tx, cur, p, 'A second payment was made for the same order; refund one of them.');
      }
      if (cur.status === 'PAID' && cur.payment) return { status: 'PAID' as const, paymentId: cur.payment.id, receiptNumber: cur.payment.receiptNumber, replayed: true };
      if (cur.status === 'NEEDS_REVIEW') return { status: 'NEEDS_REVIEW' as const, reason: cur.failureReason ?? undefined };
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: gp.invoiceId } });
      const due = paise(Number(inv.total)) - paise(Number(inv.amountPaid)) + paise(Number(inv.amountRefunded));
      if (inv.status !== 'FINALIZED' || amount > due) {
        return this.review(tx, cur, p, inv.status !== 'FINALIZED' ? `The bill is ${inv.status.toLowerCase()}; the money must be refunded or applied by staff.` : 'The bill was paid in the meantime; refund the extra amount.');
      }
      const receiptNumber = await nextReadableId(tx, 'PAYMENT_RECEIPT');
      const pay = await tx.payment.create({
        data: {
          receiptNumber, hospitalId: gp.hospitalId, invoiceId: gp.invoiceId, patientId: gp.patientId, amount: gp.amount,
          method: METHOD[p.method ?? ''] ?? 'OTHER', reference: p.id, idempotencyKey: `razorpay:${p.id}`, gatewayPaymentId: gp.id,
        },
      });
      await tx.invoice.update({ where: { id: inv.id }, data: { amountPaid: rupees(paise(Number(inv.amountPaid)) + amount) } });
      await tx.gatewayPayment.update({ where: { id: gp.id }, data: { status: 'PAID', providerPaymentId: p.id, method: p.method ?? null, paidAt: new Date() } });
      await this.audit.record({ actorType: 'SYSTEM', action: 'billing.payment.received', entityType: 'Payment', entityId: pay.id, hospitalId: gp.hospitalId, metadata: { invoiceId: inv.id, receiptNumber, amount: rupees(amount), method: pay.method, online: true, via, gatewayPaymentId: p.id } }, tx);
      await tx.transactionalOutbox.create({ data: { eventType: 'billing.payment.received', aggregateType: 'Payment', aggregateId: pay.id, hospitalId: gp.hospitalId, payload: { paymentId: pay.id, invoiceId: inv.id, patientId: gp.patientId } } });
      return { status: 'PAID' as const, paymentId: pay.id, receiptNumber, replayed: false };
    });
  }

  private async review(tx: Tx, gp: GatewayPayment, p: RazorpayPayment, reason: string): Promise<ApplyResult> {
    if (gp.status === 'CREATED' || gp.status === 'FAILED') {
      await tx.gatewayPayment.update({ where: { id: gp.id }, data: { status: 'NEEDS_REVIEW', providerPaymentId: gp.providerPaymentId ?? p.id, method: p.method ?? null, failureReason: reason } });
    }
    await this.audit.record({ actorType: 'SYSTEM', action: 'billing.online_payment_needs_review', entityType: 'GatewayPayment', entityId: gp.id, hospitalId: gp.hospitalId, metadata: { reason, gatewayPaymentId: p.id, amount: p.amount / 100 } }, tx);
    this.log.warn(`Online payment ${gp.id} needs review: ${reason}`);
    return { status: 'NEEDS_REVIEW', reason };
  }
}

export function gatewayDown(e: unknown): AppException {
  if (e instanceof RazorpayError && e.status === 503) return new AppException(HttpStatus.SERVICE_UNAVAILABLE, 'ONLINE_PAYMENT_UNAVAILABLE', e.message);
  return new AppException(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_ERROR', 'The payment service did not answer. Nothing was charged twice; please try again.');
}
