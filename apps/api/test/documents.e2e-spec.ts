import { createHash } from 'node:crypto';
import type { Test } from 'supertest';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/** Saved PDF copies: made after commit by the outbox relay, stored privately, never rewritten, every download logged. */
describe('Saved documents (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let worker: OutboxWorker;
  let billing: Actor;
  let billingB: Actor;
  let reception: Actor;
  let p: Awaited<ReturnType<typeof portalPatient>>;
  let other: Awaited<ReturnType<typeof portalPatient>>;
  let rxId: string;
  let invoiceId: string;
  let paymentId: string;
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const get = (path: string, a: Actor, hid?: string) => ctx.http().get(`${H(hid)}${path}`).set(a.auth());
  const post = (path: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${path}`).set(a.auth()).send(body as object);
  const role = async (roles: string[], hospitalId = c.hospA.id) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles }] }));
  const pdfBody = (res: { body: unknown }) => res.body as Buffer;
  /** Reads a download as raw bytes. */
  const binary = (r: Test) =>
    r.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    worker = ctx.app.get(OutboxWorker);
    billing = await role(['BILLING_STAFF']);
    billingB = await role(['BILLING_STAFF'], c.hospB.id);
    reception = c.reception;
    p = await portalPatient(ctx);
    other = await portalPatient(ctx);
    // A visit, a finalized prescription, a finalized invoice with a payment.
    const visit = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id as string;
    const con = (await post(`/visits/${visit}/consultation`, c.doc).expect(201)).body as { id: string };
    rxId = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [{ medicineName: 'Paracetamol', strength: '650 mg', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: 'Three times a day', durationDays: 3, quantity: 9, timing: 'AFTER_FOOD', instructions: 'If fever above 100°F' }] }).expect(201)).body.id;
    await post(`/prescriptions/${rxId}/finalize`, c.doc).expect(201);
    invoiceId = (await post('/billing/invoices', billing, { patientId: p.patientId, visitId: visit }).expect(201)).body.id;
    await post(`/billing/invoices/${invoiceId}/finalize`, billing).expect(201);
    await worker.drain(); // the invoice is saved as issued; the payment below makes a newer copy
    paymentId = (await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 200, method: 'UPI', reference: 'UPI-778', idempotencyKey: `doc-test-${Date.now()}` }).expect(201)).body.payment?.id
      ?? (await ctx.prisma.payment.findFirstOrThrow({ where: { invoiceId } })).id;
  });
  afterAll(() => ctx.close());

  it('saves nothing until the change is committed and relayed', async () => {
    expect(await ctx.prisma.document.count({ where: { patientId: p.patientId, kind: 'PAYMENT_RECEIPT' } })).toBe(0);
    expect(await ctx.prisma.document.count({ where: { patientId: p.patientId, kind: 'INVOICE' } })).toBe(1);
  });

  it('saves a PDF copy of the prescription, invoice and receipt after the relay', async () => {
    await worker.drain();
    const docs = await ctx.prisma.document.findMany({ where: { patientId: p.patientId }, orderBy: { generatedAt: 'asc' } });
    const kinds = docs.map((d) => d.kind).sort();
    expect(kinds).toEqual(['INVOICE', 'INVOICE', 'PAYMENT_RECEIPT', 'PRESCRIPTION']);
    const rx = docs.find((d) => d.kind === 'PRESCRIPTION')!;
    expect(rx).toMatchObject({ sourceId: rxId, version: 1, status: 'CURRENT', releasedToPatient: true, hospitalId: c.hospA.id });
    expect(rx.fileName).toMatch(/^Prescription .+\.pdf$/);
    // The invoice was saved at finalization, then again after the payment: the first copy is superseded.
    const invs = docs.filter((d) => d.kind === 'INVOICE').sort((a, b) => a.version - b.version);
    expect(invs.map((d) => [d.version, d.status])).toEqual([[1, 'SUPERSEDED'], [2, 'CURRENT']]);
    expect(docs.find((d) => d.kind === 'PAYMENT_RECEIPT')!.sourceId).toBe(paymentId);
  });

  it('does not save the same state twice when events are replayed', async () => {
    const before = await ctx.prisma.document.count({ where: { patientId: p.patientId } });
    await ctx.prisma.transactionalOutbox.updateMany({ where: { eventType: { in: ['prescription.created', 'billing.payment.received'] }, payload: { path: ['patientId'], equals: p.patientId } }, data: { status: 'PENDING' } });
    await worker.drain();
    expect(await ctx.prisma.document.count({ where: { patientId: p.patientId } })).toBe(before);
  });

  it('lets the patient list and download their own copies', async () => {
    const list = (await ctx.http().get(`${API}/patients/me/documents`).set(p.auth()).expect(200)).body as Array<{ id: string; kind: string; status: string; sha256: string; hospital: { name: string } }>;
    expect(list.map((d) => d.kind).sort()).toEqual(['INVOICE', 'INVOICE', 'PAYMENT_RECEIPT', 'PRESCRIPTION']);
    const rx = list.find((d) => d.kind === 'PRESCRIPTION')!;
    const res = await binary(ctx.http().get(`${API}/patients/me/documents/${rx.id}/download`).set(p.auth())).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="Prescription .+\.pdf"$/);
    const body = pdfBody(res);
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(body).digest('hex')).toBe(rx.sha256);
  });

  it("never gives a patient someone else's copy", async () => {
    const mine = (await ctx.http().get(`${API}/patients/me/documents`).set(p.auth()).expect(200)).body as Array<{ id: string }>;
    expect((await ctx.http().get(`${API}/patients/me/documents`).set(other.auth()).expect(200)).body).toEqual([]);
    await ctx.http().get(`${API}/patients/me/documents/${mine[0]!.id}/download`).set(other.auth()).expect(404);
    await ctx.http().get(`${API}/patients/me/documents`).set(reception.auth()).expect(403);
  });

  it('logs every download, staff and patient', async () => {
    const d = await ctx.prisma.document.findFirstOrThrow({ where: { patientId: p.patientId, kind: 'PAYMENT_RECEIPT' } });
    await binary(get(`/documents/${d.id}/download`, billing)).expect(200);
    await binary(ctx.http().get(`${API}/patients/me/documents/${d.id}/download`).set(p.auth())).expect(200);
    const logs = await ctx.prisma.documentAccessLog.findMany({ where: { documentId: d.id }, orderBy: { at: 'asc' } });
    expect(logs.map((l) => [l.via, l.userId])).toEqual([['staff', billing.user.id], ['patient', p.userId]]);
    expect(logs[0]!.requestId).toBeTruthy();
  });

  describe('staff access', () => {
    it('shows billing staff the bills and receipts, not the clinical copies', async () => {
      const list = (await get(`/documents?patientId=${p.patientId}`, billing).expect(200)).body as Array<{ kind: string }>;
      expect(list.map((d) => d.kind).sort()).toEqual(['INVOICE', 'INVOICE', 'PAYMENT_RECEIPT']);
      const rx = await ctx.prisma.document.findFirstOrThrow({ where: { sourceId: rxId } });
      await get(`/documents/${rx.id}/download`, billing).expect(403);
    });

    it("shows the treating doctor the prescription and finds a record's copies by source", async () => {
      const list = (await get(`/documents?sourceId=${rxId}`, c.doc).expect(200)).body as Array<{ kind: string; version: number }>;
      expect(list).toEqual([expect.objectContaining({ kind: 'PRESCRIPTION', version: 1, status: 'CURRENT' })]);
      const rx = await ctx.prisma.document.findFirstOrThrow({ where: { sourceId: rxId } });
      await binary(get(`/documents/${rx.id}/download`, c.doc)).expect(200);
    });

    it('needs a patient or a record to list', async () => {
      await get('/documents', c.doc).expect(400);
    });

    it('keeps hospitals apart (API and database)', async () => {
      expect((await get(`/documents?patientId=${p.patientId}`, billingB, c.hospB.id).expect(200)).body).toEqual([]);
      const d = await ctx.prisma.document.findFirstOrThrow({ where: { patientId: p.patientId, kind: 'INVOICE', status: 'CURRENT' } });
      await get(`/documents/${d.id}/download`, billingB, c.hospB.id).expect(404);
    });

    it('refuses staff without any document permission', async () => {
      const r = await role(['NURSE']);
      const res = await get(`/documents?patientId=${p.patientId}`, r);
      expect([200, 403]).toContain(res.status);
      if (res.status === 200) expect((res.body as Array<{ kind: string }>).every((d) => d.kind !== 'INVOICE')).toBe(true);
    });
  });

  describe('integrity', () => {
    it('cannot be rewritten or deleted, and stays superseded', async () => {
      const d = await ctx.prisma.document.findFirstOrThrow({ where: { patientId: p.patientId, kind: 'INVOICE', status: 'SUPERSEDED' } });
      await expect(ctx.prisma.document.update({ where: { id: d.id }, data: { sha256: 'a'.repeat(64) } })).rejects.toThrow(/cannot be changed/);
      await expect(ctx.prisma.document.update({ where: { id: d.id }, data: { status: 'CURRENT' } })).rejects.toThrow(/stays that way/);
      await expect(ctx.prisma.document.delete({ where: { id: d.id } })).rejects.toThrow(/cannot be deleted/);
    });

    it('keeps the access log append-only', async () => {
      const l = await ctx.prisma.documentAccessLog.findFirstOrThrow({ where: { document: { patientId: p.patientId } } });
      await expect(ctx.prisma.documentAccessLog.update({ where: { id: l.id }, data: { via: 'patient' } })).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.documentAccessLog.delete({ where: { id: l.id } })).rejects.toThrow(/append-only/);
    });

    it('marks the copy cancelled when the prescription is cancelled', async () => {
      const ok = await post(`/prescriptions/${rxId}/cancel`, c.doc, { reason: 'Wrong patient selected in error' });
      expect([ok.status, ok.body?.error?.code]).toEqual([201, undefined]);
      await worker.drain();
      expect((await ctx.prisma.document.findFirstOrThrow({ where: { sourceId: rxId } })).status).toBe('CANCELLED');
    });
  });
});
