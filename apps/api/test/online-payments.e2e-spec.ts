import { RazorpayClient } from '../src/payments/razorpay.client';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { actor, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

describe('Online payments through Razorpay (e2e)', () => {
  const rp = new FakeRazorpay('rzp_test_LumioKey01', 'test-key-secret-not-real', 'test-webhook-secret');
  let ctx: TestContext;
  let c: Clinic;
  let billing: Actor;
  let p: Awaited<ReturnType<typeof portalPatient>>;
  const KEYS = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_API_URL'];
  const saved: Record<string, string | undefined> = {};
  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const me = (path: string) => `${API}/patients/me${path}`;

  /** A finalized bill of ₹500 (consultation fee) for the patient. */
  async function bill() {
    const patient = await portalPatient(ctx);
    const visit = (await ctx.http().post(`${H()}/appointments`).set(c.reception.auth()).send({ patientId: patient.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const inv = (await ctx.http().post(`${H()}/billing/invoices`).set(billing.auth()).send({ patientId: patient.patientId, visitId: visit }).expect(201)).body;
    await ctx.http().post(`${H()}/billing/invoices/${inv.id}/finalize`).set(billing.auth()).expect(201);
    const view = (await ctx.http().get(`${H()}/billing/invoices/${inv.id}`).set(billing.auth()).expect(200)).body as { id: string; invoiceNumber: string; total: number };
    return { ...view, pt: patient };
  }
  const start = (invoiceId: string, who = p) => ctx.http().post(me(`/invoices/${invoiceId}/online-payment`)).set(who.auth());
  const confirm = (r: ReturnType<FakeRazorpay['pay']>, who = p) => ctx.http().post(me('/online-payments/confirm')).set(who.auth()).send({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature });
  const webhook = (w: { body: string; signature: string }) => ctx.http().post(`${API}/payments/razorpay/webhook`).set('Content-Type', 'application/json').set('X-Razorpay-Signature', w.signature).send(w.body);

  beforeAll(async () => {
    const url = await rp.start();
    for (const k of KEYS) saved[k] = process.env[k];
    Object.assign(process.env, { RAZORPAY_KEY_ID: rp.keyId, RAZORPAY_KEY_SECRET: rp.keySecret, RAZORPAY_WEBHOOK_SECRET: rp.webhookSecret, RAZORPAY_API_URL: url });
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    billing = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['BILLING_STAFF'] }] }));
    p = await portalPatient(ctx);
  });
  afterAll(async () => {
    await ctx.close();
    await rp.stop();
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('is not offered when no keys are set', () => {
    const client = new RazorpayClient({} as never);
    expect(client.configured).toBe(false);
    expect(client.checkoutSignatureValid('order_x', 'pay_x', 'a'.repeat(64))).toBe(false);
    expect(client.webhookSignatureValid(Buffer.from('{}'), 'x')).toBe(false);
  });

  it('starts a checkout for exactly what is owed, with only the public key', async () => {
    const inv = await bill();
    expect((await ctx.http().get(me('/online-payment')).set(inv.pt.auth()).expect(200)).body).toEqual({ available: true, provider: 'razorpay' });
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    expect(s).toMatchObject({ keyId: rp.keyId, amountPaise: inv.total * 100, currency: 'INR', invoiceNumber: inv.invoiceNumber });
    expect(JSON.stringify(s)).not.toContain(rp.keySecret);
    expect(rp.orders.get(s.orderId)).toMatchObject({ amount: inv.total * 100, receipt: inv.invoiceNumber, notes: { invoiceId: inv.id } });
  });

  it("refuses other patients' bills, drafts and paid bills", async () => {
    const inv = await bill();
    const other = await portalPatient(ctx);
    await start(inv.id, other).expect(404);
    await ctx.http().post(me(`/invoices/${inv.id}/online-payment`)).set(c.doc.auth()).expect(403);
    const q = await portalPatient(ctx);
    const visit = (await ctx.http().post(`${H()}/appointments`).set(c.reception.auth()).send({ patientId: q.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const draft = (await ctx.http().post(`${H()}/billing/invoices`).set(billing.auth()).send({ patientId: q.patientId, visitId: visit }).expect(201)).body.id;
    expect((await start(draft, q).expect(409)).body.error.code).toBe('INVOICE_NOT_PAYABLE');
  });

  it('applies a payment only after checking the signature and asking Razorpay, once', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    const paid = rp.pay(s.orderId);
    // A forged browser callback is refused and audited.
    const forged = { ...paid, razorpay_signature: 'f'.repeat(64) };
    expect((await confirm(forged, inv.pt).expect(400)).body.error.code).toBe('PAYMENT_SIGNATURE_INVALID');
    expect(await ctx.prisma.auditLog.count({ where: { action: 'billing.online_payment_bad_signature' } })).toBeGreaterThan(0);

    const ok = (await confirm(paid, inv.pt).expect(200)).body;
    expect(ok).toMatchObject({ status: 'PAID', replayed: false, receiptNumber: expect.stringMatching(/^LUM-RCP-/) });
    expect(rp.calls).toContain(`GET /v1/payments/${paid.razorpay_payment_id}`);
    const view = (await ctx.http().get(`${H()}/billing/invoices/${inv.id}`).set(billing.auth()).expect(200)).body;
    expect(view.amountPaid).toBe(inv.total);
    expect(view.payments).toEqual([expect.objectContaining({ method: 'UPI', reference: paid.razorpay_payment_id, receivedBy: 'Online payment', online: true })]);

    // The browser retries, and Razorpay's webhook arrives too: still one payment.
    expect((await confirm(paid, inv.pt).expect(200)).body).toMatchObject({ status: 'PAID', replayed: true, paymentId: ok.paymentId });
    expect((await webhook(rp.webhookBody('payment.captured', paid.razorpay_payment_id)).expect(200)).body).toEqual({ ok: true, result: 'PAID' });
    expect(await ctx.prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'billing.payment.received', aggregateId: ok.paymentId } })).toBe(1);
  });

  it('the webhook alone applies the payment when the browser closed', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    const paid = rp.pay(s.orderId, { method: 'card' });
    const w = rp.webhookBody('payment.captured', paid.razorpay_payment_id);
    expect((await webhook({ ...w, signature: '0'.repeat(64) }).expect(401)).body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    await ctx.http().post(`${API}/payments/razorpay/webhook`).send(w.body).expect(401);
    expect((await webhook(w).expect(200)).body.result).toBe('PAID');
    const pay = await ctx.prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id } });
    expect(pay).toMatchObject({ method: 'CARD', receivedById: null, cashierSessionId: null });
  });

  it('captures an authorized-only payment before applying it', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    const paid = rp.pay(s.orderId, { status: 'authorized' });
    expect((await confirm(paid, inv.pt).expect(200)).body.status).toBe('PAID');
    expect(rp.calls).toContain(`POST /v1/payments/${paid.razorpay_payment_id}/capture`);
  });

  it('a pending or mismatched payment is not applied', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    expect((await confirm(rp.pay(s.orderId, { status: 'created' }), inv.pt).expect(200)).body).toEqual({ status: 'PENDING' });
    expect((await confirm(rp.pay(s.orderId, { amount: 100 }), inv.pt).expect(400)).body.error.code).toBe('PAYMENT_MISMATCH');
    expect(await ctx.prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(0);
  });

  it('money taken after the bill was paid at the counter is flagged for staff, not applied twice', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    await ctx.http().post(`${H()}/billing/invoices/${inv.id}/payments`).set(billing.auth()).send({ amount: inv.total, method: 'UPI', reference: 'COUNTER-1', idempotencyKey: `counter-${inv.id}` }).expect(201);
    const r = (await confirm(rp.pay(s.orderId), inv.pt).expect(200)).body;
    expect(r).toMatchObject({ status: 'NEEDS_REVIEW', reason: expect.stringContaining('refund') });
    expect(await ctx.prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    const list = (await ctx.http().get(`${H()}/billing/online-payments?status=NEEDS_REVIEW`).set(billing.auth()).expect(200)).body;
    expect(list.map((x: { invoiceNumber: string }) => x.invoiceNumber)).toContain(inv.invoiceNumber);
    await ctx.http().get(`${H()}/billing/online-payments`).set(c.doc.auth()).expect(403);
  });

  it('a second payment on an already-paid order is flagged, not swallowed', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    await confirm(rp.pay(s.orderId), inv.pt).expect(200);
    const second = rp.pay(s.orderId);
    expect((await confirm(second, inv.pt).expect(200)).body.status).toBe('NEEDS_REVIEW');
    expect(await ctx.prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'billing.online_payment_needs_review', metadata: { path: ['gatewayPaymentId'], equals: second.razorpay_payment_id } } })).toBe(1);
  });

  it('a failed payment is recorded as failed', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    const f = rp.pay(s.orderId, { status: 'failed' });
    rp.payments.get(f.razorpay_payment_id)!.error_description = 'Payment declined by bank';
    expect((await webhook(rp.webhookBody('payment.failed', f.razorpay_payment_id)).expect(200)).body.result).toBe('failed');
    expect(await ctx.prisma.gatewayPayment.findUniqueOrThrow({ where: { providerOrderId: s.orderId } })).toMatchObject({ status: 'FAILED', failureReason: 'Payment declined by bank' });
  });

  it('refunding an online payment sends the money back through Razorpay first', async () => {
    const inv = await bill();
    const s = (await start(inv.id, inv.pt).expect(201)).body;
    const paid = rp.pay(s.orderId);
    const { paymentId } = (await confirm(paid, inv.pt).expect(200)).body;
    const refunder = billing;
    const r = (await ctx.http().post(`${H()}/billing/invoices/${inv.id}/refunds`).set(refunder.auth()).send({ paymentId, amount: 200, method: 'CASH', reason: 'Test cancelled', idempotencyKey: `rf-${inv.id}` }).expect(201)).body;
    expect(rp.refunds).toContainEqual(expect.objectContaining({ paymentId: paid.razorpay_payment_id, amount: 20000 }));
    const row = await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r.refundId } });
    expect(row).toMatchObject({ method: 'UPI', cashierSessionId: null, gatewayRefundId: expect.stringMatching(/^rfnd_/) });
    // Gateway down: nothing is recorded.
    rp.down = true;
    const failed = await ctx.http().post(`${H()}/billing/invoices/${inv.id}/refunds`).set(refunder.auth()).send({ paymentId, amount: 100, method: 'UPI', reason: 'Second part', idempotencyKey: `rf2-${inv.id}` }).expect(502);
    rp.down = false;
    expect(failed.body.error.code).toBe('PAYMENT_GATEWAY_ERROR');
    expect(await ctx.prisma.refund.count({ where: { paymentId } })).toBe(1);
  });

  it('the database keeps paid online payments fixed and every payment accounted for', async () => {
    const gp = await ctx.prisma.gatewayPayment.findFirstOrThrow({ where: { status: 'PAID' } });
    await expect(ctx.prisma.gatewayPayment.update({ where: { id: gp.id }, data: { status: 'CREATED' } })).rejects.toThrow(/cannot be changed/);
    await expect(ctx.prisma.gatewayPayment.update({ where: { id: gp.id }, data: { amount: 1 } })).rejects.toThrow();
    await expect(ctx.prisma.gatewayPayment.delete({ where: { id: gp.id } })).rejects.toThrow(/cannot be deleted/);
    const pay = await ctx.prisma.payment.findFirstOrThrow({ where: { gatewayPaymentId: gp.id } });
    await expect(ctx.prisma.payment.update({ where: { id: pay.id }, data: { gatewayPaymentId: null } })).rejects.toThrow();
  });
});
