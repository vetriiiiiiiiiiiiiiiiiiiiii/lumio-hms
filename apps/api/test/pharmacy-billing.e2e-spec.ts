import { addDays } from '../src/scheduling/time';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, portalPatient, setupClinic, todayLocal, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 5: medicine catalogue, batch stock, FEFO dispensing, transfers, billing, payments, refunds. */
describe('Pharmacy, inventory and billing (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let pharmacist: Actor;
  let pharmacistB: Actor;
  let inv: Actor;
  let inv2: Actor;
  let invB: Actor;
  let billing: Actor;
  let billingB: Actor;
  let nurse: Actor;
  let pharmA: string;
  let storeA: string;
  let pharmB: string;
  const day = (n: number) => addDays(todayLocal(), n);
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const get = (p: string, a: Actor, hid?: string) => ctx.http().get(`${H(hid)}${p}`).set(a.auth());
  const post = (p: string, a: Actor, body: unknown = {}, hid?: string) => ctx.http().post(`${H(hid)}${p}`).set(a.auth()).send(body as object);
  const patch = (p: string, a: Actor, body: unknown) => ctx.http().patch(`${H()}${p}`).set(a.auth()).send(body as object);
  const put = (p: string, a: Actor, body: unknown) => ctx.http().put(`${H()}${p}`).set(a.auth()).send(body as object);
  const del = (p: string, a: Actor) => ctx.http().delete(`${H()}${p}`).set(a.auth());
  const role = async (roles: string[], hospitalId = c.hospA.id, mfa = false) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles }], mfa }));
  const med = (name: string, extra: Record<string, unknown> = {}) => ({ medicineName: name, strength: '500 mg', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: 'Three times a day', durationDays: 5, quantity: 15, timing: 'AFTER_FOOD', ...extra });
  let key = 0;
  const idem = () => `test-key-${Date.now()}-${++key}`;

  const walkIn = async (patientId: string) => {
    const res = await post('/appointments', c.reception, { patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' });
    if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.visit.id as string;
  };
  /** Visit → consultation → finalized prescription; returns ids. */
  const prescribe = async (items: unknown[], patientId?: string) => {
    const pid = patientId ?? (await createPatient(ctx.prisma)).id;
    const visitId = await walkIn(pid);
    const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body as { id: string };
    const rx = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items }).expect(201)).body as { id: string };
    await post(`/prescriptions/${rx.id}/finalize`, c.doc).expect(201);
    return { patientId: pid, visitId, prescriptionId: rx.id };
  };
  const meds: Record<string, string> = {};
  const balance = async (warehouseId: string, batchId: string) => ctx.prisma.stockBalance.findUnique({ where: { warehouseId_batchId: { warehouseId, batchId } } });
  const batchId = async (medicineId: string, batchNumber: string) => (await ctx.prisma.medicineBatch.findUniqueOrThrow({ where: { medicineId_batchNumber: { medicineId, batchNumber } } })).id;

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    pharmacist = await role(['PHARMACIST']);
    pharmacistB = await role(['PHARMACIST'], c.hospB.id);
    inv = await role(['INVENTORY_MANAGER']);
    inv2 = await role(['INVENTORY_MANAGER']);
    invB = await role(['INVENTORY_MANAGER'], c.hospB.id);
    billing = await role(['BILLING_STAFF']);
    billingB = await role(['BILLING_STAFF'], c.hospB.id);
    nurse = await role(['NURSE']);
    pharmA = (await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospA.id, code: 'PHARM', name: 'Main pharmacy', type: 'PHARMACY' } })).id;
    storeA = (await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospA.id, code: 'STORE', name: 'Central store', type: 'CENTRAL_STORE' } })).id;
    pharmB = (await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospB.id, code: 'PHARM', name: 'Pharmacy B', type: 'PHARMACY' } })).id;
  });
  afterAll(() => ctx.close());

  // ───────────────────────── Catalogue ─────────────────────────
  describe('medicine catalogue', () => {
    it('creates medicines', async () => {
      for (const m of [
        { code: 'PCM500', genericName: 'Paracetamol', brandName: 'Calpol', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2, taxRatePercent: 12, reorderLevel: 20 },
        { code: 'AMLO5', genericName: 'Amlodipine', strength: '5 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 3.5, taxRatePercent: 12, reorderLevel: 10 },
        { code: 'IBU400', genericName: 'Ibuprofen', strength: '400 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 1.75, reorderLevel: 50 },
        { code: 'OME20', genericName: 'Omeprazole', strength: '20 mg', form: 'Capsule', unit: 'capsule', sellingPrice: 4 },
      ]) {
        const res = await post('/medicines', inv, m).expect(201);
        meds[m.code] = res.body.id;
        expect(res.body.label).toContain(m.strength);
      }
    });

    it('rejects a duplicate code', async () => {
      expect((await post('/medicines', inv, { code: 'PCM500', genericName: 'Dup', form: 'Tablet', unit: 'tablet', sellingPrice: 1 }).expect(409)).body.error.code).toBe('CODE_TAKEN');
    });

    it.each([
      ['a lower-case code', { code: 'pcm', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: 1 }],
      ['a negative price', { code: 'X1', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: -1 }],
      ['a tax rate over 100', { code: 'X2', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: 1, taxRatePercent: 120 }],
      ['no unit', { code: 'X3', genericName: 'Paracetamol', form: 'Tablet', sellingPrice: 1 }],
      ['fractions of a paisa', { code: 'X4', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: 1.005 }],
      ['a negative reorder level', { code: 'X5', genericName: 'Paracetamol', form: 'Tablet', unit: 'tablet', sellingPrice: 1, reorderLevel: -2 }],
    ])('rejects %s', async (_l, body) => {
      await post('/medicines', inv, body).expect(400);
    });

    it('lets pharmacists read but not change the catalogue', async () => {
      await get('/medicines', pharmacist).expect(200);
      await post('/medicines', pharmacist, { code: 'P1', genericName: 'X', form: 'Tablet', unit: 'tablet', sellingPrice: 1 }).expect(403);
    });

    it('refuses the catalogue to reception', async () => {
      await get('/medicines', c.reception).expect(403);
    });

    it('audits price changes', async () => {
      await patch(`/medicines/${meds.IBU400}`, inv, { sellingPrice: 2 }).expect(200);
      const a = await ctx.prisma.auditLog.findFirst({ where: { action: 'inventory.medicine.updated', entityId: meds.IBU400 } });
      expect(a?.metadata).toMatchObject({ priceFrom: 1.75, priceTo: 2 });
    });

    it('searches by generic or brand name', async () => {
      expect((await get('/medicines?q=calpol', pharmacist).expect(200)).body.map((m: { code: string }) => m.code)).toEqual(['PCM500']);
      expect((await get('/medicines?q=amlo', pharmacist).expect(200)).body.map((m: { code: string }) => m.code)).toEqual(['AMLO5']);
    });

    it('manages suppliers', async () => {
      await post('/suppliers', inv, { name: 'Chennai Pharma Distributors', gstin: '33ABCDE1234F1Z5' }).expect(201);
      expect((await post('/suppliers', inv, { name: 'Chennai Pharma Distributors' }).expect(409)).body.error.code).toBe('NAME_TAKEN');
      await post('/suppliers', inv, { name: 'Bad GST', gstin: '123' }).expect(400);
      expect((await get('/suppliers', inv).expect(200)).body).toHaveLength(1);
    });

    it('lists own warehouses and the organization’s others for transfers', async () => {
      const res = await get('/warehouses', inv).expect(200);
      expect(res.body.filter((w: { mine: boolean }) => w.mine).map((w: { id: string }) => w.id).sort()).toEqual([pharmA, storeA].sort());
      expect(res.body.some((w: { id: string; mine: boolean }) => w.id === pharmB && !w.mine)).toBe(true);
    });
  });

  // ───────────────────────── Goods receipt ─────────────────────────
  describe('goods receipt and stock', () => {
    let supplierId: string;
    beforeAll(async () => {
      supplierId = (await get('/suppliers', inv).expect(200)).body[0].id;
    });

    it('receives batches into the pharmacy with a GRN number and ledger rows', async () => {
      const res = await post('/inventory/receipts', inv, {
        warehouseId: pharmA,
        supplierId,
        supplierInvoiceRef: 'INV-778',
        items: [
          { medicineId: meds.PCM500, batchNumber: 'p-early', expiryDate: day(40), quantity: 10, purchasePrice: 1.1 },
          { medicineId: meds.PCM500, batchNumber: 'P-LATE', expiryDate: day(400), quantity: 50, purchasePrice: 1.2, sellingPrice: 2.2 },
          { medicineId: meds.AMLO5, batchNumber: 'A-1', expiryDate: day(300), quantity: 20, purchasePrice: 2 },
          { medicineId: meds.IBU400, batchNumber: 'I-1', expiryDate: day(300), quantity: 25, purchasePrice: 1 },
        ],
      }).expect(201);
      expect(res.body.grnNumber).toMatch(/^LUM-GRN-\d{6}$/);
      expect(res.body.items).toHaveLength(4);
      expect(res.body.items[0].batchNumber).toBe('P-EARLY');
      expect(res.body.totalCost).toBeCloseTo(10 * 1.1 + 50 * 1.2 + 20 * 2 + 25 * 1, 2);
      expect(await ctx.prisma.stockTransaction.count({ where: { warehouseId: pharmA, type: 'RECEIPT' } })).toBe(4);
    });

    it('uses the medicine price when no batch price is given', async () => {
      const b = await ctx.prisma.medicineBatch.findUniqueOrThrow({ where: { id: await batchId(meds.PCM500!, 'P-EARLY') } });
      expect(Number(b.sellingPrice)).toBe(2);
      const l = await ctx.prisma.medicineBatch.findUniqueOrThrow({ where: { id: await batchId(meds.PCM500!, 'P-LATE') } });
      expect(Number(l.sellingPrice)).toBe(2.2);
    });

    it('adds to an existing batch on a second receipt', async () => {
      await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, items: [{ medicineId: meds.AMLO5, batchNumber: 'A-1', expiryDate: day(300), quantity: 5, purchasePrice: 2 }] }).expect(201);
      expect((await balance(pharmA, await batchId(meds.AMLO5!, 'A-1')))!.quantity).toBe(25);
    });

    it.each([
      ['an expired batch', () => ({ items: [{ medicineId: meds.OME20, batchNumber: 'O-OLD', expiryDate: day(-1), quantity: 5, purchasePrice: 1 }] }), 400, 'BATCH_EXPIRED'],
      ['a batch expiring today', () => ({ items: [{ medicineId: meds.OME20, batchNumber: 'O-TODAY', expiryDate: day(0), quantity: 5, purchasePrice: 1 }] }), 400, 'BATCH_EXPIRED'],
      ['a known batch with a different expiry', () => ({ items: [{ medicineId: meds.AMLO5, batchNumber: 'A-1', expiryDate: day(301), quantity: 5, purchasePrice: 2 }] }), 409, 'BATCH_EXPIRY_MISMATCH'],
      ['the same batch twice', () => ({ items: [{ medicineId: meds.OME20, batchNumber: 'O-1', expiryDate: day(90), quantity: 1, purchasePrice: 1 }, { medicineId: meds.OME20, batchNumber: 'o-1', expiryDate: day(90), quantity: 1, purchasePrice: 1 }] }), 400, 'DUPLICATE_BATCH'],
      ['an unknown medicine', () => ({ items: [{ medicineId: '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01', batchNumber: 'Z', expiryDate: day(90), quantity: 1, purchasePrice: 1 }] }), 400, 'MEDICINE_NOT_AVAILABLE'],
    ])('rejects %s', async (_l, body, status, code) => {
      const res = await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, ...body() }).expect(status);
      expect(res.body.error.code).toBe(code);
    });

    it('rejects a zero quantity and a fractional quantity', async () => {
      await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, items: [{ medicineId: meds.OME20, batchNumber: 'Q', expiryDate: day(90), quantity: 0, purchasePrice: 1 }] }).expect(400);
      await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, items: [{ medicineId: meds.OME20, batchNumber: 'Q', expiryDate: day(90), quantity: 1.5, purchasePrice: 1 }] }).expect(400);
    });

    it('refuses a warehouse of another hospital', async () => {
      expect((await post('/inventory/receipts', inv, { warehouseId: pharmB, supplierId, items: [{ medicineId: meds.OME20, batchNumber: 'Q', expiryDate: day(90), quantity: 1, purchasePrice: 1 }] }).expect(400)).body.error.code).toBe('WAREHOUSE_NOT_FOUND');
    });

    it('refuses receipts by pharmacists', async () => {
      await post('/inventory/receipts', pharmacist, { warehouseId: pharmA, supplierId, items: [{ medicineId: meds.OME20, batchNumber: 'Q', expiryDate: day(90), quantity: 1, purchasePrice: 1 }] }).expect(403);
    });

    it('rolls back the whole receipt when one line fails', async () => {
      const before = await ctx.prisma.stockTransaction.count();
      await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, items: [{ medicineId: meds.OME20, batchNumber: 'GOOD', expiryDate: day(90), quantity: 5, purchasePrice: 1 }, { medicineId: meds.OME20, batchNumber: 'BAD', expiryDate: day(-5), quantity: 5, purchasePrice: 1 }] }).expect(400);
      expect(await ctx.prisma.stockTransaction.count()).toBe(before);
      expect(await ctx.prisma.medicineBatch.count({ where: { medicineId: meds.OME20, batchNumber: 'GOOD' } })).toBe(0);
    });

    it('shows stock by medicine with batches in expiry order', async () => {
      const res = await get('/inventory/stock', pharmacist).expect(200);
      const pcm = res.body.find((r: { medicine: { code: string } }) => r.medicine.code === 'PCM500');
      expect(pcm).toMatchObject({ onHand: 60, available: 60 });
      expect(pcm.batches.map((b: { batchNumber: string }) => b.batchNumber)).toEqual(['P-EARLY', 'P-LATE']);
      expect(pcm.batches[0].expiringSoon).toBe(true);
    });

    it('lists medicines below their reorder level (including none on hand)', async () => {
      const res = await get('/inventory/stock?filter=low', inv).expect(200);
      expect(res.body.map((r: { medicine: { code: string } }) => r.medicine.code).sort()).toEqual(['IBU400', 'OME20']);
    });

    it('lists batches expiring within the window', async () => {
      const res = await get('/inventory/stock?filter=expiring&days=60', inv).expect(200);
      expect(res.body.flatMap((r: { batches: Array<{ batchNumber: string }> }) => r.batches.map((b) => b.batchNumber))).toEqual(['P-EARLY']);
    });

    it('shows expired stock separately and never counts it as available', async () => {
      // Stock that has expired since it was received (inserted directly: receipts refuse expired batches).
      const b = await ctx.prisma.medicineBatch.create({ data: { hospitalId: c.hospA.id, medicineId: meds.PCM500!, batchNumber: 'P-EXPIRED', expiryDate: new Date(`${day(-3)}T00:00:00Z`), purchasePrice: 1, sellingPrice: 2 } });
      await ctx.prisma.stockBalance.create({ data: { warehouseId: pharmA, batchId: b.id, quantity: 7 } });
      await ctx.prisma.stockTransaction.create({ data: { hospitalId: c.hospA.id, warehouseId: pharmA, batchId: b.id, medicineId: meds.PCM500!, type: 'RECEIPT', quantity: 7, balanceAfter: 7 } });
      const exp = await get('/inventory/stock?filter=expired', inv).expect(200);
      expect(exp.body[0].batches.map((x: { batchNumber: string }) => x.batchNumber)).toEqual(['P-EXPIRED']);
      const all = (await get('/inventory/stock', inv).expect(200)).body.find((r: { medicine: { code: string } }) => r.medicine.code === 'PCM500');
      expect(all).toMatchObject({ onHand: 67, available: 60, expired: 7 });
      const alerts = await get('/inventory/alerts', inv).expect(200);
      expect(alerts.body).toMatchObject({ lowStock: 2, expiredBatches: 1 });
      expect(alerts.body.expiringIn90Days).toBeGreaterThanOrEqual(1);
    });

    it('keeps the catalogue stock summary consistent', async () => {
      const m = (await get('/medicines?q=Paracetamol', pharmacist).expect(200)).body[0];
      expect(m.stock).toMatchObject({ onHand: 67, available: 60, nextExpiry: day(40), low: false });
    });
  });

  // ───────────────────────── Adjustments and integrity ─────────────────────────
  describe('adjustments and ledger integrity', () => {
    let ibu: string;
    beforeAll(async () => {
      ibu = await batchId(meds.IBU400!, 'I-1');
    });

    it('writes off damaged stock with a reason', async () => {
      const res = await post('/inventory/adjustments', inv, { warehouseId: pharmA, batchId: ibu, quantity: -2, kind: 'DAMAGED', reason: 'Strip crushed in transit' }).expect(201);
      expect(res.body).toMatchObject({ type: 'WRITE_OFF', balanceAfter: 23 });
    });

    it.each([
      ['no reason', { quantity: -1, kind: 'COUNT', reason: '' }, 400, null],
      ['a zero quantity', { quantity: 0, kind: 'COUNT', reason: 'Physical count' }, 400, null],
      ['adding damaged stock', { quantity: 3, kind: 'DAMAGED', reason: 'Physical count' }, 400, 'INVALID_ADJUSTMENT'],
      ['removing more than is free', { quantity: -500, kind: 'COUNT', reason: 'Physical count' }, 409, 'INSUFFICIENT_STOCK'],
    ])('rejects %s', async (_l, body, status, code) => {
      const res = await post('/inventory/adjustments', inv, { warehouseId: pharmA, batchId: ibu, ...body }).expect(status);
      if (code) expect(res.body.error.code).toBe(code);
    });

    it('records a count correction upward', async () => {
      const res = await post('/inventory/adjustments', inv, { warehouseId: pharmA, batchId: ibu, quantity: 1, kind: 'COUNT', reason: 'Found one strip in the drawer' }).expect(201);
      expect(res.body).toMatchObject({ type: 'ADJUSTMENT_IN', balanceAfter: 24 });
    });

    it('shows adjustments in the ledger, newest first', async () => {
      const res = await get(`/inventory/ledger?batchId=${ibu}`, inv).expect(200);
      expect(res.body.map((r: { type: string; quantity: number }) => [r.type, r.quantity])).toEqual([['ADJUSTMENT_IN', 1], ['WRITE_OFF', -2], ['RECEIPT', 25]]);
      expect(res.body[1].reason).toContain('DAMAGED');
    });

    it('never lets the ledger be edited or deleted', async () => {
      await expect(ctx.prisma.stockTransaction.updateMany({ where: { batchId: ibu }, data: { quantity: 100 } })).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.stockTransaction.deleteMany({ where: { batchId: ibu } })).rejects.toThrow(/append-only/);
    });

    it('never lets a balance go negative or reserve more than is held', async () => {
      await expect(ctx.prisma.stockBalance.update({ where: { warehouseId_batchId: { warehouseId: pharmA, batchId: ibu } }, data: { quantity: -1 } })).rejects.toThrow(/stock_balances_nonnegative_chk/);
      await expect(ctx.prisma.stockBalance.update({ where: { warehouseId_batchId: { warehouseId: pharmA, batchId: ibu } }, data: { reserved: 1000 } })).rejects.toThrow(/stock_balances_nonnegative_chk/);
    });

    it('never lets a batch number or expiry be changed, or a batch deleted', async () => {
      await expect(ctx.prisma.medicineBatch.update({ where: { id: ibu }, data: { expiryDate: new Date('2099-01-01') } })).rejects.toThrow(/cannot be changed/);
      await expect(ctx.prisma.medicineBatch.delete({ where: { id: ibu } })).rejects.toThrow(/cannot be deleted/);
    });

    it('reconciles every balance with its ledger', async () => {
      const res = await get('/inventory/reconciliation', inv).expect(200);
      expect(res.body).toMatchObject({ ok: true, mismatches: [] });
      expect(res.body.checkedBalances).toBeGreaterThanOrEqual(5);
    });

    it('reports a balance that disagrees with its ledger', async () => {
      const b = await ctx.prisma.medicineBatch.create({ data: { hospitalId: c.hospA.id, medicineId: meds.OME20!, batchNumber: 'O-DRIFT', expiryDate: new Date(`${day(90)}T00:00:00Z`), purchasePrice: 1, sellingPrice: 4 } });
      await ctx.prisma.stockBalance.create({ data: { warehouseId: storeA, batchId: b.id, quantity: 3 } });
      const res = await get('/inventory/reconciliation', inv).expect(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.mismatches).toEqual([expect.objectContaining({ batchId: b.id, balance: 3, ledger: 0 })]);
      // Put it right with a proper ledger row so later checks stay clean.
      await ctx.prisma.stockTransaction.create({ data: { hospitalId: c.hospA.id, warehouseId: storeA, batchId: b.id, medicineId: meds.OME20!, type: 'RECEIPT', quantity: 3, balanceAfter: 3 } });
      expect((await get('/inventory/reconciliation', inv).expect(200)).body.ok).toBe(true);
    });

    it('needs inventory management rights for reconciliation and adjustments', async () => {
      await get('/inventory/reconciliation', pharmacist).expect(403);
      await post('/inventory/adjustments', pharmacist, { warehouseId: pharmA, batchId: ibu, quantity: -1, kind: 'COUNT', reason: 'Physical count' }).expect(403);
    });
  });

  // ───────────────────────── Dispensing ─────────────────────────
  describe('pharmacy dispensing', () => {
    let rx: Awaited<ReturnType<typeof prescribe>>;
    let dispId: string;
    let items: Array<{ id: string; prescribed: { name: string } }>;
    let portal: Awaited<ReturnType<typeof portalPatient>>;
    const line = (name: string) => items.find((i) => i.prescribed.name === name)!.id;

    beforeAll(async () => {
      portal = await portalPatient(ctx);
      rx = await prescribe([med('Paracetamol'), med('Amlodipine', { strength: '5 mg', frequency: 'Once daily', quantity: 30 }), med('Vitamin D3', { strength: '60000 IU', quantity: 4 })], portal.patientId);
    });

    it('shows the finalized prescription as incoming', async () => {
      const res = await get('/pharmacy/queue', pharmacist).expect(200);
      expect(res.body.incoming.map((p: { prescriptionId: string }) => p.prescriptionId)).toContain(rx.prescriptionId);
    });

    it('issues token 1 for today with a pharmacy reference', async () => {
      const res = await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx.prescriptionId }).expect(201);
      dispId = res.body.id;
      items = res.body.items;
      expect(res.body).toMatchObject({ token: 1, tokenDate: todayLocal(), status: 'QUEUED', warehouse: { id: pharmA } });
      expect(res.body.dispenseNumber).toMatch(/^LUM-PT-\d{6}$/);
      expect(res.body.items.map((i: { quantityRequested: number }) => i.quantityRequested)).toEqual([15, 30, 4]);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'pharmacy.token.created', aggregateId: dispId } })).toBe(1);
    });

    it('refuses a second token for the same prescription', async () => {
      expect((await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx.prescriptionId }).expect(409)).body.error.code).toBe('ALREADY_QUEUED');
    });

    it('refuses a draft prescription', async () => {
      const visitId = await walkIn((await createPatient(ctx.prisma)).id);
      const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body;
      const draft = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med('Paracetamol')] }).expect(201)).body;
      expect((await post('/pharmacy/dispensations', pharmacist, { prescriptionId: draft.id }).expect(409)).body.error.code).toBe('PRESCRIPTION_NOT_FINAL');
    });

    it('moves the prescription from incoming to waiting', async () => {
      const res = await get('/pharmacy/queue', pharmacist).expect(200);
      expect(res.body.incoming.map((p: { prescriptionId: string }) => p.prescriptionId)).not.toContain(rx.prescriptionId);
      expect(res.body.dispensations.map((d: { id: string }) => d.id)).toContain(dispId);
    });

    it('suggests catalogue matches with free stock', async () => {
      const res = await get(`/pharmacy/dispensations/${dispId}/suggestions`, pharmacist).expect(200);
      expect(res.body[line('Paracetamol')][0]).toMatchObject({ code: 'PCM500', available: 60, strengthMatches: true });
      expect(res.body[line('Amlodipine')][0]).toMatchObject({ code: 'AMLO5', available: 25 });
      expect(res.body[line('Vitamin D3')]).toEqual([]);
    });

    it('needs a decision for every line', async () => {
      const res = await post(`/pharmacy/dispensations/${dispId}/prepare`, pharmacist, { items: [{ itemId: line('Paracetamol'), medicineId: meds.PCM500, quantity: 15 }] }).expect(400);
      expect(res.body.error.code).toBe('ITEMS_INCOMPLETE');
    });

    it('needs a medicine for every line being given', async () => {
      await post(`/pharmacy/dispensations/${dispId}/prepare`, pharmacist, { items: [{ itemId: line('Paracetamol'), quantity: 15 }, { itemId: line('Amlodipine'), quantity: 0 }, { itemId: line('Vitamin D3'), quantity: 0 }] }).expect(400);
    });

    it('refuses preparation by a nurse and by the doctor', async () => {
      const body = { items: items.map((i) => ({ itemId: i.id, quantity: 0 })) };
      await post(`/pharmacy/dispensations/${dispId}/prepare`, nurse, body).expect(403);
      await post(`/pharmacy/dispensations/${dispId}/prepare`, c.doc, body).expect(403);
    });

    it('reserves first-expiry-first-out, skips expired stock, and records short lines', async () => {
      const res = await post(`/pharmacy/dispensations/${dispId}/prepare`, pharmacist, {
        items: [
          { itemId: line('Paracetamol'), medicineId: meds.PCM500, quantity: 15 },
          { itemId: line('Amlodipine'), medicineId: meds.AMLO5, quantity: 30 },
          { itemId: line('Vitamin D3'), quantity: 0, note: 'Not stocked; buy outside' },
        ],
      }).expect(201);
      expect(res.body.status).toBe('READY');
      const pcm = res.body.items.find((i: { id: string }) => i.id === line('Paracetamol'));
      expect(pcm.status).toBe('READY');
      expect(pcm.batches.map((b: { batchNumber: string; quantity: number }) => [b.batchNumber, b.quantity])).toEqual([['P-EARLY', 10], ['P-LATE', 5]]);
      expect(pcm.amount).toBeCloseTo(10 * 2 + 5 * 2.2, 2);
      expect(res.body.items.find((i: { id: string }) => i.id === line('Amlodipine'))).toMatchObject({ status: 'SHORT', quantityReserved: 25 });
      expect(res.body.items.find((i: { id: string }) => i.id === line('Vitamin D3'))).toMatchObject({ status: 'SKIPPED', note: 'Not stocked; buy outside' });
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-EXPIRED')))!.reserved).toBe(0);
    });

    it('holds reserved stock: it is no longer free for anything else', async () => {
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-EARLY')))).toMatchObject({ quantity: 10, reserved: 10 });
      const res = await post('/inventory/adjustments', inv, { warehouseId: pharmA, batchId: await batchId(meds.PCM500!, 'P-EARLY'), quantity: -1, kind: 'COUNT', reason: 'Physical count' }).expect(409);
      expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
      const stock = (await get('/inventory/stock', inv).expect(200)).body.find((r: { medicine: { code: string } }) => r.medicine.code === 'PCM500');
      expect(stock.available).toBe(45);
    });

    it('re-preparing releases the old reservation first', async () => {
      const res = await post(`/pharmacy/dispensations/${dispId}/prepare`, pharmacist, {
        items: [
          { itemId: line('Paracetamol'), medicineId: meds.PCM500, quantity: 12 },
          { itemId: line('Amlodipine'), medicineId: meds.AMLO5, quantity: 25 },
          { itemId: line('Vitamin D3'), quantity: 0 },
        ],
      }).expect(201);
      expect(res.body.items.find((i: { id: string }) => i.id === line('Amlodipine')).status).toBe('READY');
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-EARLY')))).toMatchObject({ quantity: 10, reserved: 10 });
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-LATE')))).toMatchObject({ quantity: 50, reserved: 2 });
      expect((await balance(pharmA, await batchId(meds.AMLO5!, 'A-1')))).toMatchObject({ quantity: 25, reserved: 25 });
    });

    it('tells the patient the medicines are ready', async () => {
      const res = await ctx.http().get(`${API}/patients/me/medicines`).set(portal.auth()).expect(200);
      expect(res.body[0]).toMatchObject({ token: 1, status: 'READY', statusLabel: 'Ready to collect' });
      expect(JSON.stringify(res.body)).not.toContain('P-EARLY');
    });

    it('hands over and writes DISPENSE rows that consume the reservation', async () => {
      const res = await post(`/pharmacy/dispensations/${dispId}/dispense`, pharmacist).expect(201);
      expect(res.body.status).toBe('DISPENSED');
      expect(res.body.items.find((i: { id: string }) => i.id === line('Paracetamol'))).toMatchObject({ status: 'DISPENSED', quantityDispensed: 12 });
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-EARLY')))).toMatchObject({ quantity: 0, reserved: 0 });
      expect((await balance(pharmA, await batchId(meds.PCM500!, 'P-LATE')))).toMatchObject({ quantity: 48, reserved: 0 });
      expect((await balance(pharmA, await batchId(meds.AMLO5!, 'A-1')))).toMatchObject({ quantity: 0, reserved: 0 });
      const rows = await ctx.prisma.stockTransaction.findMany({ where: { referenceId: dispId, type: 'DISPENSE' } });
      expect(rows.reduce((s, r) => s + r.quantity, 0)).toBe(-37);
    });

    it('cannot hand over or cancel twice', async () => {
      await post(`/pharmacy/dispensations/${dispId}/dispense`, pharmacist).expect(409);
      await post(`/pharmacy/dispensations/${dispId}/cancel`, pharmacist, { reason: 'Changed mind' }).expect(409);
    });

    it('shows collected medicines in the portal and keeps the ledger reconciled', async () => {
      expect((await ctx.http().get(`${API}/patients/me/medicines`).set(portal.auth()).expect(200)).body[0]).toMatchObject({ status: 'DISPENSED', statusLabel: 'Collected' });
      expect((await get('/inventory/reconciliation', inv).expect(200)).body.ok).toBe(true);
    });

    it('numbers the next token 2 and cancels it, releasing the reservation', async () => {
      const r2 = await prescribe([med('Ibuprofen', { strength: '400 mg', quantity: 10 })]);
      const d2 = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: r2.prescriptionId }).expect(201)).body;
      expect(d2.token).toBe(2);
      await post(`/pharmacy/dispensations/${d2.id}/prepare`, pharmacist, { items: [{ itemId: d2.items[0].id, medicineId: meds.IBU400, quantity: 10 }] }).expect(201);
      expect((await balance(pharmA, await batchId(meds.IBU400!, 'I-1')))!.reserved).toBe(10);
      await post(`/pharmacy/dispensations/${d2.id}/cancel`, pharmacist, { reason: 'x' }).expect(400);
      const res = await post(`/pharmacy/dispensations/${d2.id}/cancel`, pharmacist, { reason: 'Patient left without waiting' }).expect(201);
      expect(res.body.status).toBe('CANCELLED');
      expect((await balance(pharmA, await batchId(meds.IBU400!, 'I-1')))!.reserved).toBe(0);
    });

    it('never over-reserves when two pharmacists prepare at once', async () => {
      const a = await prescribe([med('Ibuprofen', { strength: '400 mg', quantity: 20 })]);
      const b = await prescribe([med('Ibuprofen', { strength: '400 mg', quantity: 20 })]);
      const da = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: a.prescriptionId }).expect(201)).body;
      const db = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: b.prescriptionId }).expect(201)).body;
      const [ra, rb] = await Promise.all([
        post(`/pharmacy/dispensations/${da.id}/prepare`, pharmacist, { items: [{ itemId: da.items[0].id, medicineId: meds.IBU400, quantity: 20 }] }),
        post(`/pharmacy/dispensations/${db.id}/prepare`, pharmacist, { items: [{ itemId: db.items[0].id, medicineId: meds.IBU400, quantity: 20 }] }),
      ]);
      expect([ra.status, rb.status]).toEqual([201, 201]);
      const reserved = ra.body.items[0].quantityReserved + rb.body.items[0].quantityReserved;
      expect(reserved).toBe(24);
      expect((await balance(pharmA, await batchId(meds.IBU400!, 'I-1')))).toMatchObject({ quantity: 24, reserved: 24 });
      await post(`/pharmacy/dispensations/${da.id}/cancel`, pharmacist, { reason: 'Test clean-up' }).expect(201);
      await post(`/pharmacy/dispensations/${db.id}/cancel`, pharmacist, { reason: 'Test clean-up' }).expect(201);
    });

    it('marks a line unavailable when there is no stock at all', async () => {
      const r = await prescribe([med('Omeprazole', { strength: '20 mg', quantity: 10 })]);
      const d = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: r.prescriptionId }).expect(201)).body;
      const res = await post(`/pharmacy/dispensations/${d.id}/prepare`, pharmacist, { items: [{ itemId: d.items[0].id, medicineId: meds.OME20, quantity: 10 }] }).expect(201);
      expect(res.body.items[0]).toMatchObject({ status: 'UNAVAILABLE', quantityReserved: 0 });
      expect((await post(`/pharmacy/dispensations/${d.id}/dispense`, pharmacist).expect(409)).body.error.code).toBe('NOTHING_TO_DISPENSE');
    });

    it('keeps another hospital’s pharmacy out', async () => {
      await get(`/pharmacy/dispensations/${dispId}`, pharmacistB).expect(403);
      await get(`/pharmacy/dispensations/${dispId}`, pharmacistB, c.hospB.id).expect(404);
      const q = (await get('/pharmacy/queue?status=all', pharmacistB, c.hospB.id).expect(200)).body;
      expect(q.dispensations).toEqual([]);
    });

    it('never deletes a dispensation', async () => {
      await expect(ctx.prisma.dispensation.delete({ where: { id: dispId } })).rejects.toThrow(/never deleted/);
    });

    it('adds pharmacy events to the patient journey', async () => {
      const res = await get(`/patients/${portal.patientId}/timeline?kinds=pharmacy`, c.doc).expect(200);
      expect(res.body.events.map((e: { event: string }) => e.event)).toEqual(expect.arrayContaining(['pharmacy.token.created', 'pharmacy.medicine.ready', 'pharmacy.dispensed']));
    });
  });

  describe('pharmacist assistance', () => {
    const start = async (items: unknown[], patientId?: string) => {
      const rx = await prescribe(items, patientId);
      return (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx.prescriptionId, warehouseId: pharmA }).expect(201)).body as { id: string; items: Array<{ id: string }> };
    };
    const assist = async (id: string) => (await get(`/pharmacy/dispensations/${id}/assist`, pharmacist).expect(200)).body;

    it('works out the full course only when the doctor’s wording is clear', async () => {
      const d = await start([med('Paracetamol', { quantity: undefined }), med('Ibuprofen', { quantity: undefined, frequency: 'When required' })]);
      const a = await assist(d.id);
      expect(d.items.map((i) => a.items[i.id].courseQuantity)).toEqual([15, null]);
      expect(a.allergies).toEqual([]);
    });

    it('lists other brands of the same medicine and strength', async () => {
      const other = (await post('/medicines', inv, { code: 'PCMX', genericName: 'Paracetamol', brandName: 'Zeta', strength: '500mg', form: 'tablet', unit: 'tablet', sellingPrice: 3 }).expect(201)).body.id;
      const strong = (await post('/medicines', inv, { code: 'PCM9', genericName: 'Paracetamol', brandName: 'Zeta Forte', strength: '900 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 3 }).expect(201)).body.id;
      const d = await start([med('Calpol')]);
      const s = (await get(`/pharmacy/dispensations/${d.id}/suggestions`, pharmacist).expect(200)).body[d.items[0]!.id] as Array<{ id: string; equivalentIds: string[] }>;
      const calpol = s.find((m) => m.id === meds.PCM500)!;
      expect(calpol.equivalentIds).toContain(other);
      expect(calpol.equivalentIds).not.toContain(strong);
    });

    it('stops a medicine the patient is allergic to, even under a brand name, until it is checked', async () => {
      // Its own medicine, so the stock counted by other tests does not change.
      const taxim = (await post('/medicines', inv, { code: 'CEF200', genericName: 'Cefixime', brandName: 'Taxim', strength: '200 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 8 }).expect(201)).body.id;
      const supplierId = (await ctx.prisma.supplier.findFirstOrThrow({ where: { hospitalId: c.hospA.id } })).id;
      await post('/inventory/receipts', inv, { warehouseId: pharmA, supplierId, items: [{ medicineId: taxim, batchNumber: 'CEF-1', expiryDate: '2030-01-31', quantity: 10, purchasePrice: 5, sellingPrice: 8 }] }).expect(201);
      const patient = await createPatient(ctx.prisma);
      const d = await start([med('Taxim', { strength: '200 mg' })], patient.id);
      await ctx.prisma.allergy.create({ data: { patientId: patient.id, hospitalId: c.hospB.id, allergen: 'Cefixime', category: 'DRUG', recordedById: c.doctor.staffId } });
      expect((await assist(d.id)).allergies).toMatchObject([{ allergen: 'Cefixime' }]);
      const line = { itemId: d.items[0]!.id, medicineId: taxim, quantity: 1 };
      expect((await post(`/pharmacy/dispensations/${d.id}/prepare`, pharmacist, { items: [line] }).expect(409)).body.error.code).toBe('ALLERGY_CONFLICT');
      expect((await ctx.prisma.dispensation.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('QUEUED');
      await post(`/pharmacy/dispensations/${d.id}/prepare`, pharmacist, { items: [{ ...line, allergyChecked: true }] }).expect(201);
      expect((await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'pharmacy.prepared', entityId: d.id } })).metadata).toMatchObject({ allergyChecked: 1 });
      await post(`/pharmacy/dispensations/${d.id}/dispense`, pharmacist, { identityChecked: true, counselled: true }).expect(201);
      expect((await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'pharmacy.dispensed', entityId: d.id } })).metadata).toMatchObject({ identityChecked: true, counselled: true });
      // The next prescription for the same medicine shows what was already collected.
      const con = await ctx.prisma.consultation.findFirstOrThrow({ where: { visit: { patientId: patient.id } } });
      const rx2 = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med('Cefixime', { strength: '200 mg' })] }).expect(201)).body;
      await post(`/prescriptions/${rx2.id}/finalize`, c.doc, { overrideAllergyReason: 'Tolerated before' }).expect(201);
      const again = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx2.id, warehouseId: pharmA }).expect(201)).body;
      expect((await assist(again.id)).doctorOverrideReason).toBe('Tolerated before');
      expect((await assist(again.id)).items[again.items[0]!.id].recent).toMatchObject([{ quantity: 1 }]);
    });

    it('is only for pharmacy staff of the same hospital', async () => {
      const d = await start([med('Paracetamol')]);
      await get(`/pharmacy/dispensations/${d.id}/assist`, c.reception).expect(403);
      await get(`/pharmacy/dispensations/${d.id}/assist`, pharmacistB, c.hospB.id).expect(404);
    });
  });

  describe('doctor and pharmacy together', () => {
    const open = async (items: unknown[], patientId?: string) => {
      const pid = patientId ?? (await createPatient(ctx.prisma)).id;
      const visitId = await walkIn(pid);
      const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body.id as string;
      await patch(`/consultations/${con}`, c.doc, { chiefComplaint: 'Fever', assessment: 'Viral fever' }).expect(200);
      const rx = (await post(`/consultations/${con}/prescriptions`, c.doc, { items }).expect(201)).body.id as string;
      return { pid, visitId, con, rx };
    };
    const close = (con: string) => post(`/consultations/${con}/finalize`, c.doc, { finalizePrescription: true });
    const token = (rx: string) => ctx.prisma.dispensation.findUnique({ where: { prescriptionId: rx } });
    let taxim: string;
    beforeAll(async () => {
      taxim = (await ctx.prisma.medicine.findFirstOrThrow({ where: { hospitalId: c.hospA.id, code: 'CEF200' } })).id;
    });

    it('shows the doctor only stock that can be given: no expired, reserved or store-room stock', async () => {
      const m = (await post('/medicines', inv, { code: 'FRM1', genericName: 'Formularin', strength: '10 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 4 }).expect(201)).body.id;
      const find = async (stockOnly = false) => (await get(`/pharmacy/formulary?q=formularin&inStock=${stockOnly}`, c.doc).expect(200)).body;
      expect(await find()).toMatchObject([{ available: 0, price: 4 }]);
      expect(await find(true)).toEqual([]);
      const add = async (warehouseId: string, batchNumber: string, days: number, quantity: number, reserved = 0) => {
        const b = await ctx.prisma.medicineBatch.create({ data: { hospitalId: c.hospA.id, medicineId: m, batchNumber, expiryDate: new Date(`${day(days)}T00:00:00Z`), purchasePrice: 1, sellingPrice: 4 } });
        await ctx.prisma.stockBalance.create({ data: { warehouseId, batchId: b.id, quantity, reserved } });
      };
      await add(pharmA, 'OLD', -3, 50);
      await add(storeA, 'STORE', 300, 70);
      await add(pharmA, 'GOOD', 300, 20, 5);
      expect(await find(true)).toMatchObject([{ available: 15 }]);
      await ctx.prisma.stockBalance.deleteMany({ where: { batch: { medicineId: m } } });
    });

    it('refuses a picked medicine from another hospital', async () => {
      const { con, rx } = await open([med('Paracetamol')]);
      const foreign = await ctx.prisma.medicine.create({ data: { hospitalId: c.hospB.id, code: 'FOR1', genericName: 'Foreign', form: 'Tablet', unit: 'tablet', sellingPrice: 1 } });
      expect((await put(`/prescriptions/${rx}`, c.doc, { items: [med('Foreign', { medicineId: foreign.id })] }).expect(400)).body.error.code).toBe('MEDICINE_NOT_AVAILABLE');
      await ctx.prisma.medicine.delete({ where: { id: foreign.id } });
      await close(con).expect(201);
    });

    it('closing with an allergy conflict closes nothing and sends nothing', async () => {
      const patient = await createPatient(ctx.prisma);
      const { con, rx, visitId } = await open([med('Cefixime', { medicineId: taxim })], patient.id);
      await ctx.prisma.allergy.create({ data: { patientId: patient.id, hospitalId: c.hospA.id, allergen: 'Cefixime', category: 'DRUG', recordedById: c.doctor.staffId } });
      expect((await close(con).expect(409)).body.error.code).toBe('ALLERGY_CONFLICT');
      expect((await ctx.prisma.visit.findUniqueOrThrow({ where: { id: visitId } })).status).toBe('OPEN');
      expect((await ctx.prisma.prescription.findUniqueOrThrow({ where: { id: rx } })).status).toBe('DRAFT');
      expect(await token(rx)).toBeNull();
    });

    it('withdraws the old token when the doctor changes the prescription, and sends the new one', async () => {
      const { con, rx } = await open([med('Taxim', { medicineId: taxim, strength: '200 mg' })]);
      await close(con).expect(201);
      const old = (await token(rx))!;
      const items = (await get(`/pharmacy/dispensations/${old.id}`, pharmacist).expect(200)).body.items;
      await post(`/pharmacy/dispensations/${old.id}/prepare`, pharmacist, { items: [{ itemId: items[0].id, medicineId: taxim, quantity: 2 }] }).expect(201);
      const reserved = async () => (await ctx.prisma.stockBalance.aggregate({ where: { batch: { medicineId: taxim } }, _sum: { reserved: true } }))._sum.reserved;
      expect(await reserved()).toBe(2);
      const next = (await post(`/prescriptions/${rx}/revise`, c.doc).expect(201)).body.id;
      await post(`/prescriptions/${next}/finalize`, c.doc).expect(201);
      expect((await token(rx))!.status).toBe('CANCELLED');
      expect(await reserved()).toBe(0);
      expect((await post(`/pharmacy/dispensations/${old.id}/dispense`, pharmacist).expect(409)).body.error.code).toBe('INVALID_STATUS_TRANSITION');
      expect(await token(next)).toMatchObject({ status: 'QUEUED' });
      await post(`/prescriptions/${next}/cancel`, c.doc, { reason: 'Not needed any more' }).expect(201);
      expect((await token(next))!.status).toBe('CANCELLED');
    });

    it('keeps the stock list from staff who neither prescribe nor dispense', async () => {
      await get('/pharmacy/formulary', c.reception).expect(403);
      await get('/pharmacy/formulary', c.doc, c.hospB.id).expect(403);
    });
  });

  describe('medicine trays', () => {
    const tray = (a: Actor, location: string, extra: Record<string, unknown> = {}) => put('/inventory/trays', a, { warehouseId: pharmA, medicineId: meds.PCM500, location, ...extra });

    it('shows the pharmacist the tray for this counter while preparing', async () => {
      expect((await tray(pharmacist, ' Rack A, Tray 3 ').expect(200)).body).toMatchObject({ location: 'Rack A, Tray 3' });
      await tray(inv, 'Bay 9', { warehouseId: storeA }).expect(200);
      const rx = await prescribe([med('Paracetamol')]);
      const d = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx.prescriptionId, warehouseId: pharmA }).expect(201)).body;
      const s = (await get(`/pharmacy/dispensations/${d.id}/suggestions`, pharmacist).expect(200)).body;
      expect(s[d.items[0].id].find((m: { id: string }) => m.id === meds.PCM500).tray).toBe('Rack A, Tray 3');
      const row = (await get('/inventory/stock?q=paracetamol', inv).expect(200)).body.find((r: { medicine: { id: string } }) => r.medicine.id === meds.PCM500);
      expect(row.trays).toHaveLength(2);
    });
    it('moves and clears a tray, and records who did it', async () => {
      await tray(inv, 'Rack B, Tray 1').expect(200);
      expect(await ctx.prisma.medicineTray.count({ where: { warehouseId: pharmA, medicineId: meds.PCM500 } })).toBe(1);
      expect((await tray(inv, '').expect(200)).body.location).toBeNull();
      expect(await ctx.prisma.medicineTray.count({ where: { warehouseId: pharmA, medicineId: meds.PCM500 } })).toBe(0);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'inventory.tray.updated', entityId: meds.PCM500 } })).toBe(4);
    });
    it('refuses other roles, other hospitals and long text', async () => {
      await tray(nurse, 'X').expect(403);
      await tray(c.admin, 'X').expect(403);
      await tray(inv, 'X', { warehouseId: pharmB }).expect((r) => expect([400, 404]).toContain(r.status));
      await tray(inv, 'x'.repeat(41)).expect(400);
      await ctx.http().put(`${H(c.hospB.id)}/inventory/trays`).set(pharmacistB.auth()).send({ warehouseId: pharmB, medicineId: meds.PCM500, location: 'X' }).expect(404);
    });
  });

  // ───────────────────────── Transfers ─────────────────────────
  describe('stock transfers', () => {
    let pcmLate: string;
    let trf: { id: string; transferNumber: string };
    beforeAll(async () => {
      pcmLate = await batchId(meds.PCM500!, 'P-LATE');
    });

    it('requests a transfer to the other hospital', async () => {
      const res = await post('/stock-transfers', inv, { fromWarehouseId: pharmA, toWarehouseId: pharmB, reason: 'Hospital B ran out', items: [{ batchId: pcmLate, quantity: 10 }] }).expect(201);
      trf = res.body;
      expect(res.body).toMatchObject({ status: 'REQUESTED', direction: 'out', to: { hospital: { id: c.hospB.id } } });
      expect(res.body.transferNumber).toMatch(/^LUM-TRF-\d{6}$/);
    });

    it.each([
      ['more than is free', () => ({ fromWarehouseId: pharmA, toWarehouseId: pharmB, items: [{ batchId: pcmLate, quantity: 999 }] }), 409, 'INSUFFICIENT_STOCK'],
      ['an expired batch', async () => ({ fromWarehouseId: pharmA, toWarehouseId: pharmB, items: [{ batchId: await batchId(meds.PCM500!, 'P-EXPIRED'), quantity: 1 }] }), 409, 'BATCH_EXPIRED'],
      ['the same warehouse', () => ({ fromWarehouseId: pharmA, toWarehouseId: pharmA, items: [{ batchId: pcmLate, quantity: 1 }] }), 400, 'SAME_WAREHOUSE'],
      ['a source warehouse of another hospital', () => ({ fromWarehouseId: pharmB, toWarehouseId: pharmA, items: [{ batchId: pcmLate, quantity: 1 }] }), 400, 'WAREHOUSE_NOT_FOUND'],
      ['a batch not in the warehouse', () => ({ fromWarehouseId: storeA, toWarehouseId: pharmB, items: [{ batchId: pcmLate, quantity: 1 }] }), 400, 'BATCH_NOT_IN_WAREHOUSE'],
    ])('rejects %s', async (_l, body, status, code) => {
      const res = await post('/stock-transfers', inv, await body()).expect(status);
      expect(res.body.error.code).toBe(code);
    });

    it('needs someone other than the requester to approve', async () => {
      expect((await post(`/stock-transfers/${trf.id}/approve`, inv).expect(403)).body.error.code).toBe('SELF_APPROVAL');
      await post(`/stock-transfers/${trf.id}/approve`, pharmacist).expect(403);
    });

    it('cannot be dispatched before approval', async () => {
      await post(`/stock-transfers/${trf.id}/dispatch`, inv).expect(409);
    });

    it('approves and dispatches, taking stock out of the sending warehouse', async () => {
      await post(`/stock-transfers/${trf.id}/approve`, inv2).expect(201);
      const res = await post(`/stock-transfers/${trf.id}/dispatch`, inv).expect(201);
      expect(res.body).toMatchObject({ status: 'DISPATCHED' });
      expect((await balance(pharmA, pcmLate))!.quantity).toBe(38);
    });

    it('is visible to the receiving hospital as incoming', async () => {
      const res = await get('/stock-transfers?direction=in', invB, c.hospB.id).expect(200);
      expect(res.body.map((t: { id: string }) => t.id)).toContain(trf.id);
      expect(res.body[0].direction).toBe('in');
    });

    it('cannot be received by the sending hospital or approved by the receiver', async () => {
      expect((await post(`/stock-transfers/${trf.id}/receive`, inv).expect(403)).body.error.code).toBe('NOT_RECEIVING_HOSPITAL');
      await post(`/stock-transfers/${trf.id}/cancel`, invB, { reason: 'Not wanted here' }, c.hospB.id).expect(403);
    });

    it('needs the medicine in the receiving hospital’s catalogue, and changes nothing until then', async () => {
      const res = await post(`/stock-transfers/${trf.id}/receive`, invB, {}, c.hospB.id).expect(409);
      expect(res.body.error.code).toBe('MEDICINE_NOT_IN_CATALOGUE');
      expect(res.body.error.message).toContain('PCM500');
      expect((await ctx.prisma.stockTransfer.findUniqueOrThrow({ where: { id: trf.id } })).status).toBe('DISPATCHED');
    });

    it('receives into the other hospital with the same batch number and expiry', async () => {
      await post('/medicines', invB, { code: 'PCM500', genericName: 'Paracetamol', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2.5 }, c.hospB.id).expect(201);
      const res = await post(`/stock-transfers/${trf.id}/receive`, invB, {}, c.hospB.id).expect(201);
      expect(res.body.status).toBe('RECEIVED');
      const bBatch = await ctx.prisma.medicineBatch.findFirstOrThrow({ where: { hospitalId: c.hospB.id, batchNumber: 'P-LATE' } });
      expect(bBatch.expiryDate.toISOString().slice(0, 10)).toBe(day(400));
      expect((await balance(pharmB, bBatch.id))!.quantity).toBe(10);
      expect(res.body.items[0].receivedBatchId).toBe(bBatch.id);
    });

    it('keeps both hospitals’ ledgers reconciled and separate', async () => {
      expect((await get('/inventory/reconciliation', inv).expect(200)).body.ok).toBe(true);
      expect((await get('/inventory/reconciliation', invB, c.hospB.id).expect(200)).body.ok).toBe(true);
      const bStock = (await get('/inventory/stock', invB, c.hospB.id).expect(200)).body;
      expect(bStock.map((r: { onHand: number }) => r.onHand)).toEqual([10]);
    });

    it('moves stock inside a hospital the same way', async () => {
      const t = (await post('/stock-transfers', inv, { fromWarehouseId: pharmA, toWarehouseId: storeA, items: [{ batchId: pcmLate, quantity: 5 }] }).expect(201)).body;
      expect(t.direction).toBe('internal');
      await post(`/stock-transfers/${t.id}/approve`, inv2).expect(201);
      await post(`/stock-transfers/${t.id}/dispatch`, inv).expect(201);
      await post(`/stock-transfers/${t.id}/receive`, inv2).expect(201);
      expect((await balance(storeA, pcmLate))!.quantity).toBe(5);
      expect((await balance(pharmA, pcmLate))!.quantity).toBe(33);
    });

    it('can be cancelled before dispatch only', async () => {
      const t = (await post('/stock-transfers', inv, { fromWarehouseId: pharmA, toWarehouseId: storeA, items: [{ batchId: pcmLate, quantity: 1 }] }).expect(201)).body;
      const res = await post(`/stock-transfers/${t.id}/cancel`, inv, { reason: 'Raised by mistake' }).expect(201);
      expect(res.body.status).toBe('CANCELLED');
      await post(`/stock-transfers/${trf.id}/cancel`, inv, { reason: 'Too late now' }).expect(409);
    });

    it('is invisible to an unrelated hospital', async () => {
      const { hospitals } = await (await import('./helpers/factory')).createOrgWithHospitals(ctx.prisma, 1);
      const stranger = await role(['INVENTORY_MANAGER'], hospitals[0]!.id);
      await get(`/stock-transfers/${trf.id}`, stranger, hospitals[0]!.id).expect(404);
      const wh = (await get('/warehouses', stranger, hospitals[0]!.id).expect(200)).body;
      expect(wh.some((w: { id: string }) => w.id === pharmA)).toBe(false);
    });
  });

  // ───────────────────────── Billing ─────────────────────────
  describe('billing', () => {
    let portal: Awaited<ReturnType<typeof portalPatient>>;
    let visitId: string;
    let invoiceId: string;
    let serviceId: string;
    let total: number;

    beforeAll(async () => {
      portal = await portalPatient(ctx);
      const r = await prescribe([med('Paracetamol', { quantity: 6 })], portal.patientId);
      visitId = r.visitId;
      const d = (await post('/pharmacy/dispensations', pharmacist, { prescriptionId: r.prescriptionId }).expect(201)).body;
      await post(`/pharmacy/dispensations/${d.id}/prepare`, pharmacist, { items: [{ itemId: d.items[0].id, medicineId: meds.PCM500, quantity: 6 }] }).expect(201);
      await post(`/pharmacy/dispensations/${d.id}/dispense`, pharmacist).expect(201);
    });

    it('lets the hospital admin manage billable services, not billing staff', async () => {
      const res = await post('/billing/services', c.admin, { code: 'DRESS', name: 'Wound dressing', category: 'PROCEDURE', price: 150, taxRatePercent: 18 }).expect(201);
      serviceId = res.body.id;
      await post('/billing/services', billing, { code: 'X', name: 'Something', category: 'OTHER', price: 1 }).expect(403);
      expect((await post('/billing/services', c.admin, { code: 'DRESS', name: 'Dup', category: 'OTHER', price: 1 }).expect(409)).body.error.code).toBe('CODE_TAKEN');
      expect((await get('/billing/services', billing).expect(200)).body).toHaveLength(1);
    });

    it('lists the visit’s unbilled charges from real records', async () => {
      const res = await get(`/billing/visits/${visitId}/charges`, billing).expect(200);
      const types = res.body.charges.map((x: { sourceType: string }) => x.sourceType);
      expect(types).toEqual(['CONSULTATION', 'MEDICINE']);
      const consult = res.body.charges[0];
      expect(consult).toMatchObject({ unitPrice: 500, lineTotal: 500 });
      const medLine = res.body.charges[1];
      // 6 tablets of P-LATE at 2.20 + 12% tax
      expect(medLine).toMatchObject({ quantity: 6, unitPrice: 2.2, taxRatePercent: 12, taxAmount: 1.58, lineTotal: 14.78 });
    });

    it('lists the patient’s visits here with what is still unbilled', async () => {
      const res = await get(`/billing/patients/${portal.patientId}/visits`, billing).expect(200);
      expect(res.body).toEqual([expect.objectContaining({ id: visitId, unbilledLines: 2, unbilledAmount: 514.78, invoices: [] })]);
      expect((await get(`/billing/patients/${portal.patientId}/visits`, billingB, c.hospB.id).expect(200)).body).toEqual([]);
      await get(`/billing/patients/${portal.patientId}/visits`, pharmacist).expect(403);
    });

    it('starts a draft invoice with every unbilled charge', async () => {
      const res = await post('/billing/invoices', billing, { patientId: portal.patientId, visitId }).expect(201);
      invoiceId = res.body.id;
      expect(res.body.invoiceNumber).toMatch(/^LUM-INV-\d{6}$/);
      expect(res.body).toMatchObject({ status: 'DRAFT', subtotal: 513.2, taxTotal: 1.58, total: 514.78, balance: 514.78 });
    });

    it('allows one draft per visit and never bills a record twice', async () => {
      expect((await post('/billing/invoices', billing, { patientId: portal.patientId, visitId }).expect(409)).body.error.code).toBe('DRAFT_EXISTS');
      expect((await get(`/billing/visits/${visitId}/charges`, billing).expect(200)).body.charges).toEqual([]);
      const again = await post(`/billing/invoices/${invoiceId}/visit-charges`, billing).expect(201);
      expect(again.body.items).toHaveLength(2);
    });

    it('checks the visit belongs to the patient', async () => {
      const other = await createPatient(ctx.prisma);
      expect((await post('/billing/invoices', billing, { patientId: other.id, visitId }).expect(400)).body.error.code).toBe('VISIT_PATIENT_MISMATCH');
    });

    it('adds and removes a catalogue service', async () => {
      const res = await post(`/billing/invoices/${invoiceId}/items`, billing, { serviceId, quantity: 2 }).expect(201);
      const line = res.body.items.find((i: { sourceType: string }) => i.sourceType === 'SERVICE');
      expect(line).toMatchObject({ quantity: 2, unitPrice: 150, taxAmount: 54, lineTotal: 354 });
      const removed = await del(`/billing/invoices/${invoiceId}/items/${line.id}`, billing).expect(200);
      expect(removed.body.items).toHaveLength(2);
      await post(`/billing/invoices/${invoiceId}/items`, billing, { serviceId, quantity: 1 }).expect(201);
    });

    it('keeps discounts to people allowed to approve them', async () => {
      const inv1 = (await get(`/billing/invoices/${invoiceId}`, billing).expect(200)).body;
      const consult = inv1.items.find((i: { sourceType: string }) => i.sourceType === 'CONSULTATION');
      await put(`/billing/invoices/${invoiceId}/items/${consult.id}/discount`, billing, { discount: 100, reason: 'Staff family' }).expect(403);
      await put(`/billing/invoices/${invoiceId}/items/${consult.id}/discount`, c.admin, { discount: 100 }).expect(400);
      expect((await put(`/billing/invoices/${invoiceId}/items/${consult.id}/discount`, c.admin, { discount: 600, reason: 'Too much' }).expect(400)).body.error.code).toBe('DISCOUNT_TOO_LARGE');
      const res = await put(`/billing/invoices/${invoiceId}/items/${consult.id}/discount`, c.admin, { discount: 100, reason: 'Senior citizen concession' }).expect(200);
      expect(res.body.items.find((i: { id: string }) => i.id === consult.id)).toMatchObject({ discount: 100, lineTotal: 400, discountReason: 'Senior citizen concession' });
      expect(res.body.discountTotal).toBe(100);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'billing.discount.applied', entityId: invoiceId } })).toBe(1);
    });

    it('refuses payment on a draft', async () => {
      expect((await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 10, method: 'UPI', reference: 'UPI123', idempotencyKey: idem() }).expect(409)).body.error.code).toBe('INVOICE_NOT_FINALIZED');
    });

    it('finalizes and freezes the invoice', async () => {
      const res = await post(`/billing/invoices/${invoiceId}/finalize`, billing).expect(201);
      total = res.body.total;
      expect(res.body).toMatchObject({ status: 'FINALIZED', subtotal: 663.2, discountTotal: 100, taxTotal: 28.58, total: 591.78 });
      expect((await post(`/billing/invoices/${invoiceId}/items`, billing, { serviceId }).expect(409)).body.error.code).toBe('INVOICE_NOT_DRAFT');
      await expect(ctx.prisma.invoice.update({ where: { id: invoiceId }, data: { total: 1 } })).rejects.toThrow(/finalized invoice/);
      await expect(ctx.prisma.invoiceItem.updateMany({ where: { invoiceId }, data: { unitPrice: 1 } })).rejects.toThrow(/finalized invoice/);
      await expect(ctx.prisma.invoiceItem.deleteMany({ where: { invoiceId } })).rejects.toThrow(/finalized invoice/);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'billing.invoice.created', aggregateId: invoiceId } })).toBe(1);
    });

    it('cannot finalize an empty invoice', async () => {
      const p = await createPatient(ctx.prisma);
      const empty = (await post('/billing/invoices', billing, { patientId: p.id }).expect(201)).body;
      expect((await post(`/billing/invoices/${empty.id}/finalize`, billing).expect(409)).body.error.code).toBe('EMPTY_INVOICE');
      await post(`/billing/invoices/${empty.id}/cancel`, billing, { reason: 'Opened by mistake' }).expect(201);
    });

    describe('payments', () => {
      let cashKey: string;
      let cashPaymentId: string;

      it('needs an open cashier session for cash', async () => {
        expect((await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 100, method: 'CASH', idempotencyKey: idem() }).expect(409)).body.error.code).toBe('NO_OPEN_SESSION');
      });

      it('opens one session per cashier', async () => {
        const res = await post('/billing/session/open', billing, { openingFloat: 1000 }).expect(201);
        expect(res.body).toMatchObject({ openingFloat: 1000, expectedCash: 1000, closedAt: null });
        expect((await post('/billing/session/open', billing, { openingFloat: 5 }).expect(409)).body.error.code).toBe('SESSION_ALREADY_OPEN');
      });

      it('records a partial cash payment with a receipt number', async () => {
        cashKey = idem();
        const res = await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 300, method: 'CASH', idempotencyKey: cashKey }).expect(201);
        cashPaymentId = res.body.paymentId;
        expect(res.body).toMatchObject({ replayed: false, invoice: { amountPaid: 300, balance: 291.78 } });
        expect(res.body.receiptNumber).toMatch(/^LUM-RCP-\d{6}$/);
      });

      it('returns the same payment when a request is retried with the same key', async () => {
        const res = await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 300, method: 'CASH', idempotencyKey: cashKey }).expect(201);
        expect(res.body).toMatchObject({ replayed: true, paymentId: cashPaymentId, invoice: { amountPaid: 300 } });
        expect(await ctx.prisma.payment.count({ where: { invoiceId } })).toBe(1);
      });

      it('refuses the same key for a different payment', async () => {
        expect((await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 50, method: 'CASH', idempotencyKey: cashKey }).expect(409)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      });

      it('records exactly one payment when the same request arrives five times at once', async () => {
        const k = idem();
        const results = await Promise.all(Array.from({ length: 5 }, () => post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 50, method: 'CASH', idempotencyKey: k })));
        expect(results.every((r) => r.status === 201)).toBe(true);
        expect(new Set(results.map((r) => r.body.paymentId)).size).toBe(1);
        expect(await ctx.prisma.payment.count({ where: { invoiceId, idempotencyKey: k } })).toBe(1);
        expect((await get(`/billing/invoices/${invoiceId}`, billing).expect(200)).body.amountPaid).toBe(350);
      });

      it.each([
        ['UPI without a reference', { amount: 10, method: 'UPI' }, 400],
        ['a zero amount', { amount: 0, method: 'CASH' }, 400],
        ['a short key', { amount: 10, method: 'CASH', idempotencyKey: 'abc' }, 400],
        ['an unknown method', { amount: 10, method: 'CHEQUE', reference: 'CHQ-1' }, 400],
      ])('rejects %s', async (_l, body, status) => {
        await post(`/billing/invoices/${invoiceId}/payments`, billing, { idempotencyKey: idem(), ...body }).expect(status);
      });

      it('refuses overpayment', async () => {
        const res = await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 1000, method: 'CARD', reference: 'CARD-9981', idempotencyKey: idem() }).expect(400);
        expect(res.body.error.code).toBe('OVERPAYMENT');
        expect(res.body.error.message).toContain('241.78');
      });

      it('takes the rest by UPI and closes the balance', async () => {
        const res = await post(`/billing/invoices/${invoiceId}/payments`, billing, { amount: 241.78, method: 'UPI', reference: 'UPI-42X9', idempotencyKey: idem() }).expect(201);
        expect(res.body.invoice).toMatchObject({ amountPaid: total, balance: 0 });
      });

      it('refuses payments from reception and other hospitals', async () => {
        await post(`/billing/invoices/${invoiceId}/payments`, c.reception, { amount: 1, method: 'CASH', idempotencyKey: idem() }).expect(403);
        await post(`/billing/invoices/${invoiceId}/payments`, billingB, { amount: 1, method: 'CASH', idempotencyKey: idem() }).expect(403);
        await get(`/billing/invoices/${invoiceId}`, billingB, c.hospB.id).expect(404);
      });

      it('keeps payments append-only', async () => {
        await expect(ctx.prisma.payment.updateMany({ where: { invoiceId }, data: { amount: 1 } })).rejects.toThrow(/append-only/);
        await expect(ctx.prisma.payment.deleteMany({ where: { invoiceId } })).rejects.toThrow(/append-only/);
      });

      describe('refunds and cancellation', () => {
        it('needs a reason and cannot exceed the payment', async () => {
          await post(`/billing/invoices/${invoiceId}/refunds`, billing, { paymentId: cashPaymentId, amount: 10, method: 'CASH', reason: 'no', idempotencyKey: idem() }).expect(400);
          expect((await post(`/billing/invoices/${invoiceId}/refunds`, billing, { paymentId: cashPaymentId, amount: 301, method: 'CASH', reason: 'Overcharged', idempotencyKey: idem() }).expect(400)).body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
        });

        it('refunds part of a cash payment, audited and idempotent', async () => {
          const k = idem();
          const res = await post(`/billing/invoices/${invoiceId}/refunds`, billing, { paymentId: cashPaymentId, amount: 100, method: 'CASH', reason: 'Dressing not done', idempotencyKey: k }).expect(201);
          expect(res.body.refundNumber).toMatch(/^LUM-REF-\d{6}$/);
          expect(res.body.invoice).toMatchObject({ amountRefunded: 100, balance: 100 });
          const again = await post(`/billing/invoices/${invoiceId}/refunds`, billing, { paymentId: cashPaymentId, amount: 100, method: 'CASH', reason: 'Dressing not done', idempotencyKey: k }).expect(201);
          expect(again.body.replayed).toBe(true);
          expect(await ctx.prisma.refund.count({ where: { invoiceId } })).toBe(1);
          const refund = await ctx.prisma.refund.findFirstOrThrow({ where: { invoiceId } });
          expect(await ctx.prisma.auditLog.count({ where: { action: 'billing.refund.completed', entityId: refund.id } })).toBe(1);
        });

        it('refuses refunds from people without refund rights', async () => {
          await post(`/billing/invoices/${invoiceId}/refunds`, c.reception, { paymentId: cashPaymentId, amount: 1, method: 'CASH', reason: 'Not allowed', idempotencyKey: idem() }).expect(403);
        });

        it('will not cancel a finalized invoice while payments are held', async () => {
          expect((await post(`/billing/invoices/${invoiceId}/cancel`, billing, { reason: 'Billed the wrong patient' }).expect(409)).body.error.code).toBe('PAYMENTS_HELD');
        });

        it('cancels after everything is refunded, and the visit can be billed again', async () => {
          const inv1 = (await get(`/billing/invoices/${invoiceId}`, billing).expect(200)).body;
          for (const p of inv1.payments) {
            const left = Math.round((p.amount - p.refunded) * 100) / 100;
            if (left > 0) await post(`/billing/invoices/${invoiceId}/refunds`, billing, { paymentId: p.id, amount: left, method: p.method, reason: 'Invoice raised in error', idempotencyKey: idem() }).expect(201);
          }
          const res = await post(`/billing/invoices/${invoiceId}/cancel`, billing, { reason: 'Invoice raised in error' }).expect(201);
          expect(res.body).toMatchObject({ status: 'CANCELLED', amountPaid: total, amountRefunded: total });
          const charges = (await get(`/billing/visits/${visitId}/charges`, billing).expect(200)).body.charges;
          expect(charges.map((x: { sourceType: string }) => x.sourceType)).toEqual(['CONSULTATION', 'MEDICINE']);
          await expect(ctx.prisma.invoice.update({ where: { id: invoiceId }, data: { notes: 'x' } })).rejects.toThrow(/cancelled invoice/);
        });

        it('re-bills the visit on a new invoice', async () => {
          const res = await post('/billing/invoices', billing, { patientId: portal.patientId, visitId }).expect(201);
          expect(res.body.items).toHaveLength(2);
          const fin = await post(`/billing/invoices/${res.body.id}/finalize`, billing).expect(201);
          await post(`/billing/invoices/${res.body.id}/payments`, billing, { amount: fin.body.total, method: 'CARD', reference: 'CARD-1102', idempotencyKey: idem() }).expect(201);
        });
      });

      it('closes the cashier session with expected cash and variance', async () => {
        const cur = (await get('/billing/session', billing).expect(200)).body.session;
        // float 1000 + cash 300 + 50 − refunds 100 − 250 (the rest of the cash payments)
        expect(cur.expectedCash).toBe(1000);
        const res = await post('/billing/session/close', billing, { countedCash: 990, notes: 'Short by ten' }).expect(201);
        expect(res.body).toMatchObject({ expectedCash: 1000, countedCash: 990, variance: -10 });
        expect((await get('/billing/session', billing).expect(200)).body.session).toBeNull();
        expect((await post('/billing/session/close', billing, { countedCash: 1 }).expect(409)).body.error.code).toBe('NO_OPEN_SESSION');
      });

      it('reports the day’s collections from the payment and refund rows', async () => {
        const res = await get('/billing/reports/daily', billing).expect(200);
        const paid = await ctx.prisma.payment.aggregate({ where: { hospitalId: c.hospA.id }, _sum: { amount: true } });
        const refunded = await ctx.prisma.refund.aggregate({ where: { hospitalId: c.hospA.id }, _sum: { amount: true } });
        expect(res.body.collected).toBeCloseTo(Number(paid._sum.amount), 2);
        expect(res.body.refunded).toBeCloseTo(Number(refunded._sum.amount), 2);
        expect(res.body.net).toBeCloseTo(Number(paid._sum.amount) - Number(refunded._sum.amount), 2);
        expect(res.body.invoicesCancelled).toBe(2);
        expect(res.body.outstanding.invoices).toBe(0);
        expect((await get('/billing/sessions', billing).expect(200)).body).toHaveLength(1);
      });

      it('keeps reconciliation reports to billing.reconcile', async () => {
        await get('/billing/reports/daily', c.reception).expect(403);
        await get('/billing/sessions', pharmacist).expect(403);
      });
    });

    it('lists unpaid invoices', async () => {
      const p = await createPatient(ctx.prisma);
      const v = await walkIn(p.id);
      const i = (await post('/billing/invoices', billing, { patientId: p.id, visitId: v }).expect(201)).body;
      await post(`/billing/invoices/${i.id}/finalize`, billing).expect(201);
      const res = await get('/billing/invoices?status=unpaid', billing).expect(200);
      expect(res.body.map((x: { id: string }) => x.id)).toEqual([i.id]);
      expect(res.body[0].balance).toBe(500);
    });

    it('shows patients their own finalized bills only', async () => {
      const mine = (await ctx.http().get(`${API}/patients/me/invoices`).set(portal.auth()).expect(200)).body;
      expect(mine.map((x: { status: string }) => x.status).sort()).toEqual(['CANCELLED', 'FINALIZED']);
      expect(JSON.stringify(mine)).not.toContain('receivedBy');
      const detail = await ctx.http().get(`${API}/patients/me/invoices/${invoiceId}`).set(portal.auth()).expect(200);
      expect(detail.body.refunds.length).toBeGreaterThan(0);
      const other = await portalPatient(ctx);
      await ctx.http().get(`${API}/patients/me/invoices/${invoiceId}`).set(other.auth()).expect(404);
    });

    it('adds billing to the journey for billing staff and the patient, not for doctors', async () => {
      const doctor = await get(`/patients/${portal.patientId}/timeline`, c.doc).expect(200);
      expect(doctor.body.events.some((e: { kind: string }) => e.kind === 'billing')).toBe(false);
      // The admin may read invoices but not clinical records at all.
      await get(`/patients/${portal.patientId}/timeline?kinds=billing`, c.admin).expect(403);
      // The treating doctor who also holds a billing role sees billing events.
      const billingRole = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'BILLING_STAFF' } });
      await ctx.prisma.userRole.create({ data: { userId: c.doctor.user.id, roleId: billingRole.id, hospitalId: c.hospA.id } });
      const both = await get(`/patients/${portal.patientId}/timeline?kinds=billing`, c.doc).expect(200);
      expect(both.body.events.map((e: { event: string }) => e.event)).toEqual(expect.arrayContaining(['billing.invoice.created', 'billing.payment.received', 'billing.refund.completed']));
      const mine = await ctx.http().get(`${API}/patients/me/timeline`).set(portal.auth()).expect(200);
      expect(mine.body.events.some((e: { event: string }) => e.event === 'billing.payment.received')).toBe(true);
    });
  });
});
