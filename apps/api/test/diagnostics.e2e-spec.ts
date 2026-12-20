import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 4: laboratory and radiology catalogues, orders, results, verification, release, portal. */
describe('Diagnostics: laboratory and radiology (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let tech: Actor;
  let verifier: Actor;
  let verifier2: Actor;
  let techVerifier: Actor;
  let radiographer: Actor;
  let radiologist: Actor;
  let nurse: Actor;
  let techB: Actor;
  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const get = (p: string, a: Actor) => ctx.http().get(`${H()}${p}`).set(a.auth());
  const post = (p: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${p}`).set(a.auth()).send(body as object);
  const patch = (p: string, a: Actor, body: unknown) => ctx.http().patch(`${H()}${p}`).set(a.auth()).send(body as object);
  const put = (p: string, a: Actor, body: unknown) => ctx.http().put(`${H()}${p}`).set(a.auth()).send(body as object);

  const walkIn = async (patientId: string) => {
    const res = await post('/appointments', c.reception, { patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' });
    if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.visit.id as string;
  };
  const role = async (roles: string[], hospitalId = c.hospA.id) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles }], mfa: true }));

  const CBC = {
    code: 'CBC',
    name: 'Complete blood count',
    category: 'Haematology',
    specimenType: 'EDTA blood',
    price: 350,
    turnaroundHours: 6,
    parameters: [
      { code: 'HB', name: 'Haemoglobin', unit: 'g/dL', ranges: [{ sex: 'MALE', low: 13, high: 17, criticalLow: 7, criticalHigh: 20 }, { sex: 'FEMALE', low: 12, high: 15, criticalLow: 7, criticalHigh: 20 }, { low: 12, high: 17 }] },
      { code: 'WBC', name: 'Total leucocyte count', unit: '×10³/µL', ranges: [{ low: 4, high: 11, criticalLow: 2, criticalHigh: 30 }] },
    ],
  };
  const tests: Record<string, { id: string; parameters: Array<{ id: string; code: string }> }> = {};
  const services: Record<string, string> = {};
  let packageId: string;
  const pid = (test: string, code: string) => tests[test]!.parameters.find((p) => p.code === code)!.id;

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    tech = await role(['LAB_TECHNICIAN']);
    verifier = await role(['LAB_VERIFIER']);
    verifier2 = await role(['LAB_VERIFIER']);
    techVerifier = await role(['LAB_TECHNICIAN', 'LAB_VERIFIER']);
    radiographer = await role(['RADIOLOGY_STAFF']);
    radiologist = await role(['RADIOLOGIST']);
    nurse = await role(['NURSE']);
    techB = await role(['LAB_TECHNICIAN'], c.hospB.id);
  });
  afterAll(() => ctx.close());

  // ───────────────────────── Catalogue ─────────────────────────
  describe('lab catalogue', () => {
    it('lets the hospital admin create a test with parameters and sex-specific ranges', async () => {
      const res = await post('/lab/tests', c.admin, CBC).expect(201);
      tests.CBC = res.body;
      expect(res.body.parameters).toHaveLength(2);
      expect(res.body.parameters[0].ranges).toHaveLength(3);
      expect(res.body.price).toBe(350);
    });

    it('rejects a duplicate test code', async () => {
      const res = await post('/lab/tests', c.admin, CBC).expect(409);
      expect(res.body.error.code).toBe('CODE_TAKEN');
    });

    it.each([
      ['no parameters', { ...CBC, code: 'X1', parameters: [] }],
      ['lower-case code', { ...CBC, code: 'cbc2' }],
      ['negative price', { ...CBC, code: 'X2', price: -1 }],
      ['low above high', { ...CBC, code: 'X3', parameters: [{ code: 'A', name: 'A', ranges: [{ low: 5, high: 3 }] }] }],
      ['critical inside normal range', { ...CBC, code: 'X4', parameters: [{ code: 'A', name: 'A', ranges: [{ low: 5, high: 10, criticalLow: 6 }] }] }],
      ['option parameter without options', { ...CBC, code: 'X5', parameters: [{ code: 'A', name: 'A', valueType: 'OPTION' }] }],
      ['normal option not among options', { ...CBC, code: 'X6', parameters: [{ code: 'A', name: 'A', valueType: 'OPTION', options: ['Nil'], normalOptions: ['None'] }] }],
      ['numeric limits on a text parameter', { ...CBC, code: 'X7', parameters: [{ code: 'A', name: 'A', valueType: 'TEXT', ranges: [{ low: 1 }] }] }],
      ['duplicate parameter codes', { ...CBC, code: 'X8', parameters: [{ code: 'A', name: 'A' }, { code: 'A', name: 'B' }] }],
      ['too many decimals in price', { ...CBC, code: 'X9', price: 10.123 }],
    ])('rejects %s', async (_label, body) => {
      await post('/lab/tests', c.admin, body).expect(400);
    });

    it('creates the remaining demo tests', async () => {
      const defs = [
        { code: 'FBS', name: 'Fasting blood sugar', category: 'Biochemistry', specimenType: 'Fluoride plasma', price: 120, parameters: [{ code: 'GLU', name: 'Glucose', unit: 'mg/dL', decimals: 0, ranges: [{ low: 70, high: 99, criticalLow: 50, criticalHigh: 400 }] }] },
        { code: 'K', name: 'Serum potassium', category: 'Biochemistry', specimenType: 'Serum', price: 180, parameters: [{ code: 'K', name: 'Potassium', unit: 'mmol/L', ranges: [{ low: 3.5, high: 5.1, criticalLow: 2.8, criticalHigh: 6.2 }] }] },
        {
          code: 'URINE',
          name: 'Urine routine',
          category: 'Clinical pathology',
          specimenType: 'Urine',
          price: 150,
          parameters: [
            { code: 'COLOUR', name: 'Colour', valueType: 'TEXT' },
            { code: 'PROT', name: 'Protein', valueType: 'OPTION', options: ['Nil', 'Trace', '1+', '2+'], normalOptions: ['Nil'] },
          ],
        },
        { code: 'OLD', name: 'Retired test', category: 'Biochemistry', specimenType: 'Serum', price: 90, parameters: [{ code: 'A', name: 'Analyte A' }, { code: 'B', name: 'Analyte B' }] },
      ];
      for (const d of defs) tests[d.code] = (await post('/lab/tests', c.admin, d).expect(201)).body;
    });

    it('lets doctors and lab staff read the catalogue', async () => {
      const a = await get('/lab/tests', c.doc).expect(200);
      expect(a.body.map((t: { code: string }) => t.code)).toEqual(expect.arrayContaining(['CBC', 'FBS', 'K', 'URINE']));
      await get('/lab/tests', tech).expect(200);
    });

    it('refuses the catalogue to reception (no ordering or lab permission)', async () => {
      await get('/lab/tests', c.reception).expect(403);
    });

    it('refuses catalogue changes to doctors', async () => {
      await post('/lab/tests', c.doc, { ...CBC, code: 'DOC1' }).expect(403);
      await patch(`/lab/tests/${tests.CBC!.id}`, c.doc, { price: 1 }).expect(403);
    });

    it('searches the catalogue', async () => {
      const res = await get('/lab/tests?q=potass', c.doc).expect(200);
      expect(res.body.map((t: { code: string }) => t.code)).toEqual(['K']);
    });

    it('deactivates a dropped parameter instead of deleting it', async () => {
      const res = await patch(`/lab/tests/${tests.OLD!.id}`, c.admin, { parameters: [{ code: 'A', name: 'Analyte A' }] }).expect(200);
      const b = res.body.parameters.find((p: { code: string }) => p.code === 'B');
      expect(b.isActive).toBe(false);
      expect(await ctx.prisma.labParameter.count({ where: { testId: tests.OLD!.id } })).toBe(2);
      const doctorView = (await get('/lab/tests?q=Retired', c.doc).expect(200)).body[0];
      expect(doctorView.parameters.map((p: { code: string }) => p.code)).toEqual(['A']);
    });

    it('hides a deactivated test from doctors but not from the admin with includeInactive', async () => {
      await patch(`/lab/tests/${tests.OLD!.id}`, c.admin, { isActive: false }).expect(200);
      expect((await get('/lab/tests', c.doc).expect(200)).body.some((t: { code: string }) => t.code === 'OLD')).toBe(false);
      expect((await get('/lab/tests?includeInactive=true', c.admin).expect(200)).body.some((t: { code: string }) => t.code === 'OLD')).toBe(true);
      // includeInactive is ignored without catalogue rights
      expect((await get('/lab/tests?includeInactive=true', c.doc).expect(200)).body.some((t: { code: string }) => t.code === 'OLD')).toBe(false);
    });

    it('audits catalogue price changes', async () => {
      await patch(`/lab/tests/${tests.FBS!.id}`, c.admin, { price: 130 }).expect(200);
      const a = await ctx.prisma.auditLog.findFirst({ where: { action: 'lab.test.updated', entityId: tests.FBS!.id }, orderBy: { occurredAt: 'desc' } });
      expect(a?.metadata).toMatchObject({ priceFrom: 120, priceTo: 130 });
      await patch(`/lab/tests/${tests.FBS!.id}`, c.admin, { price: 120 }).expect(200);
    });

    it('keeps hospital catalogues separate', async () => {
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/lab/tests`).set(techB.auth()).expect(403);
      const res = await ctx.http().get(`${API}/hospitals/${c.hospB.id}/lab/tests`).set(techB.auth()).expect(200);
      expect(res.body).toEqual([]);
    });

    it.each([
      ['a single test', () => ({ code: 'P1', name: 'Pack', price: 100, testIds: [tests.CBC!.id] }), 400],
      ['the same test twice', () => ({ code: 'P2', name: 'Pack', price: 100, testIds: [tests.CBC!.id, tests.CBC!.id] }), 400],
      ['an inactive test', () => ({ code: 'P3', name: 'Pack', price: 100, testIds: [tests.CBC!.id, tests.OLD!.id] }), 400],
    ])('rejects a package with %s', async (_l, body, status) => {
      await post('/lab/packages', c.admin, body()).expect(status);
    });

    it('creates a package and reports its list price', async () => {
      const res = await post('/lab/packages', c.admin, { code: 'BASIC', name: 'Basic check', price: 400, testIds: [tests.CBC!.id, tests.FBS!.id] }).expect(201);
      packageId = res.body.id;
      const list = await get('/lab/packages', c.doc).expect(200);
      expect(list.body.find((p: { id: string }) => p.id === packageId)).toMatchObject({ price: 400, listPrice: 470 });
    });
  });

  describe('radiology catalogue', () => {
    it('creates services', async () => {
      for (const s of [
        { code: 'XR-CHEST', name: 'X-ray chest PA', modality: 'XRAY', bodyPart: 'Chest', price: 400, durationMinutes: 10 },
        { code: 'XR-KNEE', name: 'X-ray knee', modality: 'XRAY', bodyPart: 'Knee', price: 350, durationMinutes: 10 },
        { code: 'USG-ABD', name: 'Ultrasound abdomen', modality: 'ULTRASOUND', price: 1200, durationMinutes: 20, preparationInstructions: 'Fast 6 hours' },
      ]) {
        services[s.code] = (await post('/radiology/services', c.admin, s).expect(201)).body.id;
      }
    });

    it('rejects a duplicate code and invalid durations', async () => {
      expect((await post('/radiology/services', c.admin, { code: 'XR-CHEST', name: 'Dup', modality: 'XRAY', price: 1 }).expect(409)).body.error.code).toBe('CODE_TAKEN');
      await post('/radiology/services', c.admin, { code: 'Q1', name: 'Too short', modality: 'XRAY', price: 1, durationMinutes: 2 }).expect(400);
      await post('/radiology/services', c.admin, { code: 'Q2', name: 'Bad modality', modality: 'PET', price: 1 }).expect(400);
    });

    it('is readable by doctors and radiology staff, not reception', async () => {
      expect((await get('/radiology/services', c.doc).expect(200)).body).toHaveLength(3);
      await get('/radiology/services', radiographer).expect(200);
      await get('/radiology/services', c.reception).expect(403);
    });

    it('updates and deactivates a service', async () => {
      const res = await patch(`/radiology/services/${services['XR-KNEE']}`, c.admin, { isActive: false }).expect(200);
      expect(res.body.isActive).toBe(false);
      expect((await get('/radiology/services', c.doc).expect(200)).body).toHaveLength(2);
    });
  });

  // ───────────────────────── Lab ordering ─────────────────────────
  describe('lab ordering', () => {
    let patientId: string;
    let visitId: string;

    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      visitId = await walkIn(patientId);
    });

    it('splits a package price over its tests and skips a test ordered twice', async () => {
      const res = await post(`/visits/${visitId}/lab-orders`, c.doc, { packageIds: [packageId], testIds: [tests.CBC!.id], priority: 'URGENT' }).expect(201);
      expect(res.body.orderNumber).toMatch(/^LUM-LO-\d{6}$/);
      expect(res.body.items).toHaveLength(2);
      const prices = res.body.items.map((i: { price: number }) => i.price);
      expect(prices.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(400, 2);
      expect(prices).toEqual([297.87, 102.13]);
      expect(res.body.status).toBe('ORDERED');
    });

    it('writes an outbox event and an audit row', async () => {
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'lab.order.created' } })).toBeGreaterThan(0);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'lab.order.created' } })).toBeGreaterThan(0);
    });

    it('refuses another doctor', async () => {
      const res = await post(`/visits/${visitId}/lab-orders`, c.doc2, { testIds: [tests.FBS!.id] }).expect(403);
      expect(res.body.error.code).toBe('NOT_TREATING_DOCTOR');
    });

    it('refuses reception, nurses and lab staff (no investigation.order)', async () => {
      for (const a of [c.reception, nurse, tech]) await post(`/visits/${visitId}/lab-orders`, a, { testIds: [tests.FBS!.id] }).expect(403);
    });

    it('rejects an empty order', async () => {
      await post(`/visits/${visitId}/lab-orders`, c.doc, {}).expect(400);
    });

    it('rejects inactive, unknown and other-hospital tests', async () => {
      expect((await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: [tests.OLD!.id] }).expect(400)).body.error.code).toBe('TEST_NOT_AVAILABLE');
      await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: ['6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01'] }).expect(400);
      const bTest = await ctx.prisma.labTest.create({ data: { hospitalId: c.hospB.id, code: 'BT', name: 'B test', category: 'X', specimenType: 'Serum', price: 1, parameters: { create: [{ code: 'A', name: 'A' }] } } });
      await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: [bTest.id] }).expect(400);
    });

    it('refuses orders on a closed visit', async () => {
      const v2 = await walkIn((await createPatient(ctx.prisma)).id);
      await ctx.prisma.visit.update({ where: { id: v2 }, data: { status: 'COMPLETED', completedAt: new Date() } });
      expect((await post(`/visits/${v2}/lab-orders`, c.doc, { testIds: [tests.FBS!.id] }).expect(409)).body.error.code).toBe('VISIT_CLOSED');
    });

    it('lists STAT orders first on the lab worklist', async () => {
      const v3 = await walkIn((await createPatient(ctx.prisma)).id);
      const stat = (await post(`/visits/${v3}/lab-orders`, c.doc, { testIds: [tests.K!.id], priority: 'STAT' }).expect(201)).body;
      const list = await get('/lab/worklist?stage=collect', tech).expect(200);
      expect(list.body[0].id).toBe(stat.id);
    });

    it('keeps the price snapshot when the catalogue price changes', async () => {
      const order = (await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: [tests.FBS!.id] }).expect(201)).body;
      await patch(`/lab/tests/${tests.FBS!.id}`, c.admin, { price: 999 }).expect(200);
      const again = (await get(`/lab-orders/${order.id}`, tech).expect(200)).body;
      expect(again.items[0].price).toBe(120);
      await patch(`/lab/tests/${tests.FBS!.id}`, c.admin, { price: 120 }).expect(200);
    });
  });

  // ───────────────────────── Lab workflow ─────────────────────────
  describe('lab workflow', () => {
    let patientId: string;
    let visitId: string;
    let orderId: string;
    let cbcItem: string;
    let kItem: string;
    let sampleId: string;
    let portal: Awaited<ReturnType<typeof portalPatient>>;

    beforeAll(async () => {
      portal = await portalPatient(ctx);
      patientId = portal.patientId;
      await ctx.prisma.patient.update({ where: { id: patientId }, data: { gender: 'FEMALE' } });
      visitId = await walkIn(patientId);
      const order = (await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: [tests.CBC!.id, tests.K!.id] }).expect(201)).body;
      orderId = order.id;
      cbcItem = order.items.find((i: { testId: string }) => i.testId === tests.CBC!.id).id;
      kItem = order.items.find((i: { testId: string }) => i.testId === tests.K!.id).id;
    });

    it('shows the order on the collection worklist', async () => {
      const res = await get('/lab/worklist?stage=collect', tech).expect(200);
      expect(res.body.some((o: { id: string }) => o.id === orderId)).toBe(true);
    });

    it('refuses sample collection by a doctor', async () => {
      await post(`/lab-orders/${orderId}/samples`, c.doc, { itemIds: [cbcItem], specimenType: 'EDTA blood' }).expect(403);
    });

    it('rejects collecting a test that is not in the order', async () => {
      const res = await post(`/lab-orders/${orderId}/samples`, tech, { itemIds: ['6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01'], specimenType: 'Serum' }).expect(400);
      expect(res.body.error.code).toBe('ITEM_NOT_IN_ORDER');
    });

    it('collects a sample with a printed sample number', async () => {
      const res = await post(`/lab-orders/${orderId}/samples`, tech, { itemIds: [cbcItem], specimenType: 'EDTA blood' }).expect(201);
      sampleId = res.body.sampleId;
      expect(res.body.sampleNumber).toMatch(/^LUM-SMP-\d{6}$/);
      expect(res.body.order.items.find((i: { id: string }) => i.id === cbcItem).status).toBe('COLLECTED');
    });

    it('refuses to collect the same test twice', async () => {
      await post(`/lab-orders/${orderId}/samples`, tech, { itemIds: [cbcItem], specimenType: 'EDTA blood' }).expect(409);
    });

    it('refuses results before the sample reaches the lab', async () => {
      await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '13' }] }).expect(409);
    });

    it('receives the sample in the lab', async () => {
      const res = await post(`/lab-samples/${sampleId}/receive`, tech).expect(201);
      expect(res.body.items.find((i: { id: string }) => i.id === cbcItem).status).toBe('RECEIVED');
      await post(`/lab-samples/${sampleId}/receive`, tech).expect(409);
    });

    it('joins a second test with the same specimen to the received sample', async () => {
      const res = await post(`/lab-orders/${orderId}/samples`, tech, { itemIds: [kItem], specimenType: 'edta blood' }).expect(201);
      expect(res.body.sampleId).toBe(sampleId);
      expect(res.body.order.items.find((i: { id: string }) => i.id === kItem).status).toBe('RECEIVED');
    });

    it('shows the range that applies to this (female) patient on the entry form', async () => {
      const res = await get(`/lab-orders/${orderId}`, tech).expect(200);
      const hb = res.body.items.find((i: { id: string }) => i.id === cbcItem).parameters.find((p: { code: string }) => p.code === 'HB');
      expect(hb.referenceText).toBe('12–15');
    });

    it.each([
      ['a non-numeric value', () => [{ parameterId: pid('CBC', 'HB'), value: 'high' }], 'VALUE_NOT_NUMERIC'],
      ['a parameter from another test', () => [{ parameterId: pid('K', 'K'), value: '4' }], 'UNKNOWN_PARAMETER'],
      ['a parameter twice', () => [{ parameterId: pid('CBC', 'HB'), value: '13' }, { parameterId: pid('CBC', 'HB'), value: '14' }], 'DUPLICATE_PARAMETER'],
    ])('rejects %s', async (_l, results, code) => {
      const res = await put(`/lab-order-items/${cbcItem}/results`, tech, { results: results() }).expect(400);
      expect(res.body.error.code).toBe(code);
    });

    it('saves a draft value and flags it against the patient range', async () => {
      const res = await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '10.5' }] }).expect(200);
      const item = res.body.items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.status).toBe('IN_PROCESS');
      expect(item.results[0]).toMatchObject({ value: '10.5', flag: 'LOW', referenceText: '12–15', unit: 'g/dL', locked: false });
    });

    it('will not submit until every parameter has a value', async () => {
      const res = await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '10.5' }], submit: true }).expect(400);
      expect(res.body.error.code).toBe('RESULTS_INCOMPLETE');
    });

    it('submits complete results for verification', async () => {
      const res = await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'WBC'), value: '12.2' }], submit: true }).expect(200);
      const item = res.body.items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.status).toBe('RESULTED');
      expect(item.results.find((r: { name: string }) => r.name === 'Total leucocyte count').flag).toBe('HIGH');
    });

    it('does not allow editing submitted results', async () => {
      await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '11' }] }).expect(409);
    });

    it('shows no results to the doctor before verification', async () => {
      const res = await get(`/visits/${visitId}/investigations`, c.doc).expect(200);
      const item = res.body.lab[0].items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.shownVersion).toBeNull();
      expect(item.results).toEqual([]);
    });

    it('lets the verifier send results back with a reason', async () => {
      await post(`/lab-order-items/${cbcItem}/send-back`, verifier, { reason: 'no' }).expect(400);
      const res = await post(`/lab-order-items/${cbcItem}/send-back`, verifier, { reason: 'Recheck Hb; looks haemolysed' }).expect(201);
      const item = res.body.items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.status).toBe('IN_PROCESS');
      expect(item.verifications[0]).toMatchObject({ approved: false, comment: 'Recheck Hb; looks haemolysed' });
    });

    it('refuses verification by a technician (no lab.result.verify)', async () => {
      await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '10.8' }], submit: true }).expect(200);
      await post(`/lab-order-items/${cbcItem}/verify`, tech).expect(403);
    });

    it('verifies, locks the values and records who verified', async () => {
      const res = await post(`/lab-order-items/${cbcItem}/verify`, verifier, { comment: 'Checked' }).expect(201);
      const item = res.body.items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.status).toBe('VERIFIED');
      expect(item.results.every((r: { locked: boolean }) => r.locked)).toBe(true);
      expect(item.verifications.at(-1)).toMatchObject({ approved: true, version: 1 });
    });

    it('freezes verified values in the database', async () => {
      await expect(ctx.prisma.labResult.updateMany({ where: { orderItemId: cbcItem }, data: { value: '99' } })).rejects.toThrow(/cannot be changed/);
      await expect(ctx.prisma.labResult.deleteMany({ where: { orderItemId: cbcItem } })).rejects.toThrow();
    });

    it('keeps verification history append-only and never deletes orders', async () => {
      await expect(ctx.prisma.labVerification.updateMany({ where: { orderItemId: cbcItem }, data: { comment: 'x' } })).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.labOrder.delete({ where: { id: orderId } })).rejects.toThrow();
    });

    it('shows verified results to the treating doctor', async () => {
      const res = await get(`/visits/${visitId}/investigations`, c.doc).expect(200);
      const item = res.body.lab[0].items.find((i: { id: string }) => i.id === cbcItem);
      expect(item.shownVersion).toBe(1);
      expect(item.results.map((r: { value: string }) => r.value)).toEqual(['10.8', '12.2']);
    });

    it('does not show unreleased results in the patient portal', async () => {
      const res = await ctx.http().get(`${API}/patients/me/lab-reports`).set(portal.auth()).expect(200);
      expect(res.body).toEqual([]);
    });

    it('refuses release by a technician', async () => {
      await post(`/lab-orders/${orderId}/release`, tech).expect(403);
    });

    it('releases verified results and creates the report number', async () => {
      const res = await post(`/lab-orders/${orderId}/release`, verifier).expect(201);
      expect(res.body.reportNumber).toMatch(/^LUM-LR-\d{6}$/);
      expect(res.body.items.find((i: { id: string }) => i.id === cbcItem).status).toBe('RELEASED');
      expect(res.body.status).toBe('IN_PROGRESS');
    });

    it('has nothing more to release', async () => {
      expect((await post(`/lab-orders/${orderId}/release`, verifier).expect(409)).body.error.code).toBe('NOTHING_TO_RELEASE');
    });

    it('shows the released report in the portal with flags, and potassium as pending', async () => {
      const list = await ctx.http().get(`${API}/patients/me/lab-reports`).set(portal.auth()).expect(200);
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).toMatchObject({ complete: false, outsideRange: 2 });
      const detail = await ctx.http().get(`${API}/patients/me/lab-reports/${orderId}`).set(portal.auth()).expect(200);
      const cbc = detail.body.tests.find((t: { name: string }) => t.name === 'Complete blood count');
      expect(cbc).toMatchObject({ ready: true, version: 1, underCorrection: false });
      expect(cbc.results[0]).toMatchObject({ name: 'Haemoglobin', value: '10.8', flag: 'LOW' });
      expect(detail.body.tests.find((t: { name: string }) => t.name === 'Serum potassium')).toMatchObject({ ready: false, results: [] });
    });

    it('does not show one patient another patient’s report', async () => {
      const other = await portalPatient(ctx);
      await ctx.http().get(`${API}/patients/me/lab-reports/${orderId}`).set(other.auth()).expect(404);
    });

    it('saves a PDF copy of the released report for the patient and staff', async () => {
      await ctx.app.get(OutboxWorker).drain();
      const docs = await ctx.prisma.document.findMany({ where: { sourceId: orderId, kind: 'LAB_REPORT' } });
      expect(docs).toEqual([expect.objectContaining({ version: 1, status: 'CURRENT', releasedToPatient: true })]);
      const mine = (await ctx.http().get(`${API}/patients/me/documents`).set(portal.auth()).expect(200)).body as Array<{ kind: string }>;
      expect(mine.map((d) => d.kind)).toContain('LAB_REPORT');
    });

    describe('critical values', () => {
      let alertId: string;

      it('raises an alert for the ordering doctor when a critical value is verified', async () => {
        await put(`/lab-order-items/${kItem}/results`, tech, { results: [{ parameterId: pid('K', 'K'), value: '7.0' }], submit: true }).expect(200);
        const res = await post(`/lab-order-items/${kItem}/verify`, verifier, { release: true }).expect(201);
        expect(res.body.items.find((i: { id: string }) => i.id === kItem).status).toBe('RELEASED');
        expect(res.body.status).toBe('COMPLETED');
        const inbox = await get('/doctor/results', c.doc).expect(200);
        const alert = inbox.body.criticalAlerts.find((a: { orderId: string }) => a.orderId === orderId);
        expect(alert).toMatchObject({ parameterName: 'Potassium', value: '7.0 mmol/L', flag: 'CRITICAL_HIGH' });
        alertId = alert.id;
        expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'lab.critical_value', aggregateId: kItem } })).toBe(1);
      });

      it('lists open critical alerts for the lab to phone through', async () => {
        const res = await get('/lab/critical-alerts', tech).expect(200);
        expect(res.body.some((a: { id: string }) => a.id === alertId)).toBe(true);
      });

      it('refuses acknowledgement by a doctor with no care relationship', async () => {
        await post(`/lab-critical-alerts/${alertId}/acknowledge`, c.doc2, {}).expect(403);
      });

      it('lets the ordering doctor acknowledge once', async () => {
        await post(`/lab-critical-alerts/${alertId}/acknowledge`, c.doc, { note: 'Patient called back; repeat ordered' }).expect(201);
        await post(`/lab-critical-alerts/${alertId}/acknowledge`, c.doc, {}).expect(409);
        expect((await get('/lab/critical-alerts', tech).expect(200)).body.some((a: { id: string }) => a.id === alertId)).toBe(false);
      });
    });

    describe('doctor review', () => {
      it('lists the verified order in the doctor inbox', async () => {
        const res = await get('/doctor/results', c.doc).expect(200);
        expect(res.body.lab.find((o: { id: string }) => o.id === orderId)).toMatchObject({ abnormalValues: 3 });
      });

      it('refuses review by a doctor without a care relationship', async () => {
        await post(`/lab-orders/${orderId}/review`, c.doc2).expect(403);
      });

      it('marks it reviewed and drops it from the inbox', async () => {
        const res = await post(`/lab-orders/${orderId}/review`, c.doc).expect(201);
        expect(res.body.reviewed).not.toBeNull();
        expect((await get('/doctor/results', c.doc).expect(200)).body.lab.some((o: { id: string }) => o.id === orderId)).toBe(false);
      });
    });

    describe('corrections', () => {
      it('refuses a correction of unverified results', async () => {
        const v = await walkIn((await createPatient(ctx.prisma)).id);
        const o = (await post(`/visits/${v}/lab-orders`, c.doc, { testIds: [tests.FBS!.id] }).expect(201)).body;
        await post(`/lab-order-items/${o.items[0].id}/correct`, verifier, { reason: 'Typo in value' }).expect(409);
      });

      it('starts a new version; the released version stays visible as "under correction"', async () => {
        const res = await post(`/lab-order-items/${cbcItem}/correct`, verifier, { reason: 'Wrong Hb transcribed' }).expect(201);
        const item = res.body.items.find((i: { id: string }) => i.id === cbcItem);
        expect(item).toMatchObject({ status: 'IN_PROCESS', resultVersion: 2, releasedVersion: 1, correctionReason: 'Wrong Hb transcribed' });
        const portalView = await ctx.http().get(`${API}/patients/me/lab-reports/${orderId}`).set(portal.auth()).expect(200);
        expect(portalView.body.tests.find((t: { name: string }) => t.name === 'Complete blood count')).toMatchObject({ version: 1, underCorrection: true });
        const doctorView = await get(`/visits/${visitId}/investigations`, c.doc).expect(200);
        expect(doctorView.body.lab[0].items.find((i: { id: string }) => i.id === cbcItem)).toMatchObject({ shownVersion: 1, correctionInProgress: true });
      });

      it('needs a second person to verify the corrected values', async () => {
        await put(`/lab-order-items/${cbcItem}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '12.8' }], submit: true }).expect(200);
        // The person who started the correction copied the values, so they count as an author.
        expect((await post(`/lab-order-items/${cbcItem}/verify`, verifier).expect(403)).body.error.code).toBe('SELF_VERIFICATION');
        await post(`/lab-order-items/${cbcItem}/verify`, verifier2, { release: true }).expect(201);
      });

      it('shows the corrected version once released and keeps the old one in the database', async () => {
        const detail = await ctx.http().get(`${API}/patients/me/lab-reports/${orderId}`).set(portal.auth()).expect(200);
        const cbc = detail.body.tests.find((t: { name: string }) => t.name === 'Complete blood count');
        expect(cbc).toMatchObject({ version: 2, underCorrection: false });
        expect(cbc.results[0]).toMatchObject({ value: '12.8', flag: 'NORMAL' });
        expect(await ctx.prisma.labResult.count({ where: { orderItemId: cbcItem, version: 1, locked: true } })).toBe(2);
      });

      it('puts the corrected order back in the doctor inbox', async () => {
        expect((await get('/doctor/results', c.doc).expect(200)).body.lab.some((o: { id: string }) => o.id === orderId)).toBe(true);
      });
    });

    it('builds lab events into the staff and patient timelines', async () => {
      const staff = await get(`/patients/${patientId}/timeline?kinds=lab`, c.doc).expect(200);
      const events = staff.body.events.map((e: { event: string }) => e.event);
      expect(events).toEqual(expect.arrayContaining(['lab.order.created', 'lab.sample.collected', 'lab.report.verified', 'lab.report.released', 'lab.report.reviewed']));
      const mine = await ctx.http().get(`${API}/patients/me/timeline`).set(portal.auth()).expect(200);
      const pe = mine.body.events.filter((e: { kind: string }) => e.kind === 'lab').map((e: { event: string }) => e.event);
      expect(pe).toEqual(expect.arrayContaining(['lab.order.created', 'lab.report.released']));
      expect(pe).not.toContain('lab.sample.collected');
    });
  });

  // ───────────────────────── Four-eyes, rejection, cancellation, flags ─────────────────────────
  describe('lab rules', () => {
    const newOrder = async (testIds: string[], gender?: 'MALE' | 'FEMALE') => {
      const p = await createPatient(ctx.prisma);
      if (gender) await ctx.prisma.patient.update({ where: { id: p.id }, data: { gender } });
      const visitId = await walkIn(p.id);
      const o = (await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds }).expect(201)).body;
      return { patientId: p.id, visitId, order: o, items: o.items as Array<{ id: string; testId: string }> };
    };
    const collectAndReceive = async (orderId: string, itemIds: string[], specimen: string, by: Actor = tech) => {
      const s = (await post(`/lab-orders/${orderId}/samples`, by, { itemIds, specimenType: specimen }).expect(201)).body;
      await post(`/lab-samples/${s.sampleId}/receive`, by).expect(201);
      return s.sampleId as string;
    };

    it('refuses self-verification by someone who entered the values', async () => {
      const { order, items } = await newOrder([tests.FBS!.id]);
      await collectAndReceive(order.id, [items[0]!.id], 'Fluoride plasma', techVerifier);
      await put(`/lab-order-items/${items[0]!.id}/results`, techVerifier, { results: [{ parameterId: pid('FBS', 'GLU'), value: '92' }], submit: true }).expect(200);
      expect((await post(`/lab-order-items/${items[0]!.id}/verify`, techVerifier).expect(403)).body.error.code).toBe('SELF_VERIFICATION');
      await post(`/lab-order-items/${items[0]!.id}/verify`, verifier).expect(201);
    });

    it('refuses "verify and release" from someone without release rights', async () => {
      const { order, items } = await newOrder([tests.FBS!.id]);
      await collectAndReceive(order.id, [items[0]!.id], 'Fluoride plasma');
      await put(`/lab-order-items/${items[0]!.id}/results`, tech, { results: [{ parameterId: pid('FBS', 'GLU'), value: '92' }], submit: true }).expect(200);
      // A hospital-defined role that may verify but not release.
      const perms = await ctx.prisma.permission.findMany({ where: { code: { in: ['hospital.read', 'lab.order.read', 'lab.result.verify'] } } });
      const r = await ctx.prisma.role.create({ data: { code: `VERIFY_ONLY_${Date.now()}`, name: 'Verify only', scope: 'HOSPITAL', description: 'test', isSystem: false, permissions: { create: perms.map((p) => ({ permissionId: p.id })) } } });
      const u = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: [r.code] }] });
      const verifyOnly = await actor(ctx, u);
      expect((await post(`/lab-order-items/${items[0]!.id}/verify`, verifyOnly, { release: true }).expect(403)).body.error.message).toMatch(/release/);
      const res = await post(`/lab-order-items/${items[0]!.id}/verify`, verifyOnly).expect(201);
      expect(res.body.items[0].status).toBe('VERIFIED');
    });

    it.each([
      ['MALE', '12.5', 'LOW'],
      ['FEMALE', '12.5', 'NORMAL'],
      ['FEMALE', '6.5', 'CRITICAL_LOW'],
      ['MALE', '21', 'CRITICAL_HIGH'],
      [undefined, '12.5', 'NORMAL'],
    ] as const)('flags haemoglobin for a %s patient: %s → %s', async (gender, value, flag) => {
      const { order, items } = await newOrder([tests.CBC!.id], gender);
      await collectAndReceive(order.id, [items[0]!.id], 'EDTA blood');
      const res = await put(`/lab-order-items/${items[0]!.id}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value }] }).expect(200);
      expect(res.body.items[0].results[0].flag).toBe(flag);
    });

    it.each([
      ['Nil', 'Nil', 'NORMAL'],
      ['nil', 'Nil', 'NORMAL'],
      ['2+', '2+', 'ABNORMAL'],
    ])('handles option value %s', async (value, stored, flag) => {
      const { order, items } = await newOrder([tests.URINE!.id]);
      await collectAndReceive(order.id, [items[0]!.id], 'Urine');
      const res = await put(`/lab-order-items/${items[0]!.id}/results`, tech, { results: [{ parameterId: pid('URINE', 'PROT'), value }] }).expect(200);
      expect(res.body.items[0].results[0]).toMatchObject({ value: stored, flag });
    });

    it('rejects an option that is not allowed', async () => {
      const { order, items } = await newOrder([tests.URINE!.id]);
      await collectAndReceive(order.id, [items[0]!.id], 'Urine');
      expect((await put(`/lab-order-items/${items[0]!.id}/results`, tech, { results: [{ parameterId: pid('URINE', 'PROT'), value: '5+' }] }).expect(400)).body.error.code).toBe('VALUE_NOT_ALLOWED');
    });

    it('lets a text value be marked abnormal', async () => {
      const { order, items } = await newOrder([tests.URINE!.id]);
      await collectAndReceive(order.id, [items[0]!.id], 'Urine');
      const res = await put(`/lab-order-items/${items[0]!.id}/results`, tech, { results: [{ parameterId: pid('URINE', 'COLOUR'), value: 'Red', abnormal: true }] }).expect(200);
      expect(res.body.items[0].results[0].flag).toBe('ABNORMAL');
    });

    describe('sample rejection', () => {
      let order: { id: string };
      let item: string;
      let sampleId: string;

      beforeAll(async () => {
        const o = await newOrder([tests.CBC!.id]);
        order = o.order;
        item = o.items[0]!.id;
        sampleId = await collectAndReceive(order.id, [item], 'EDTA blood');
        await put(`/lab-order-items/${item}/results`, tech, { results: [{ parameterId: pid('CBC', 'HB'), value: '13' }] }).expect(200);
      });

      it('needs a reason', async () => {
        await post(`/lab-samples/${sampleId}/reject`, tech, { reason: 'bad' }).expect(400);
      });

      it('sends the tests back for recollection and discards draft values', async () => {
        const res = await post(`/lab-samples/${sampleId}/reject`, tech, { reason: 'Clotted sample' }).expect(201);
        expect(res.body.items[0]).toMatchObject({ status: 'ORDERED', sampleId: null });
        expect(res.body.samples[0]).toMatchObject({ status: 'REJECTED', rejectionReason: 'Clotted sample' });
        expect(await ctx.prisma.labResult.count({ where: { orderItemId: item } })).toBe(0);
      });

      it('cannot reject the same sample twice', async () => {
        await post(`/lab-samples/${sampleId}/reject`, tech, { reason: 'Clotted sample' }).expect(409);
      });

      it('collects a new sample for the same specimen', async () => {
        const res = await post(`/lab-orders/${order.id}/samples`, tech, { itemIds: [item], specimenType: 'EDTA blood' }).expect(201);
        expect(res.body.sampleId).not.toBe(sampleId);
      });

      it('cannot reject a sample once results are submitted', async () => {
        const o = await newOrder([tests.FBS!.id]);
        const s = await collectAndReceive(o.order.id, [o.items[0]!.id], 'Fluoride plasma');
        await put(`/lab-order-items/${o.items[0]!.id}/results`, tech, { results: [{ parameterId: pid('FBS', 'GLU'), value: '90' }], submit: true }).expect(200);
        expect((await post(`/lab-samples/${s}/reject`, tech, { reason: 'Clotted sample' }).expect(409)).body.error.code).toBe('SAMPLE_IN_USE');
      });
    });

    describe('cancellation', () => {
      it('lets the ordering doctor cancel a test that has not been resulted', async () => {
        const { items } = await newOrder([tests.FBS!.id, tests.K!.id]);
        const res = await post(`/lab-order-items/${items[0]!.id}/cancel`, c.doc, { reason: 'Not needed now' }).expect(201);
        expect(res.body.items.find((i: { id: string }) => i.id === items[0]!.id)).toMatchObject({ status: 'CANCELLED', cancelReason: 'Not needed now' });
      });

      it('refuses another doctor and reception', async () => {
        const { items } = await newOrder([tests.FBS!.id]);
        expect((await post(`/lab-order-items/${items[0]!.id}/cancel`, c.doc2, { reason: 'Not needed now' }).expect(403)).body.error.code).toBe('NOT_ORDERING_DOCTOR');
        await post(`/lab-order-items/${items[0]!.id}/cancel`, c.reception, { reason: 'Not needed now' }).expect(403);
      });

      it('lets the lab cancel too', async () => {
        const { items } = await newOrder([tests.FBS!.id]);
        await post(`/lab-order-items/${items[0]!.id}/cancel`, tech, { reason: 'Duplicate request' }).expect(201);
      });

      it('refuses to cancel submitted results', async () => {
        const o = await newOrder([tests.FBS!.id]);
        await collectAndReceive(o.order.id, [o.items[0]!.id], 'Fluoride plasma');
        await put(`/lab-order-items/${o.items[0]!.id}/results`, tech, { results: [{ parameterId: pid('FBS', 'GLU'), value: '90' }], submit: true }).expect(200);
        await post(`/lab-order-items/${o.items[0]!.id}/cancel`, c.doc, { reason: 'Not needed now' }).expect(409);
      });

      it('marks an order with every test cancelled as cancelled', async () => {
        const { order, items } = await newOrder([tests.FBS!.id]);
        const res = await post(`/lab-order-items/${items[0]!.id}/cancel`, c.doc, { reason: 'Not needed now' }).expect(201);
        expect(res.body.status).toBe('CANCELLED');
        expect((await get(`/lab-orders/${order.id}`, tech).expect(200)).body.status).toBe('CANCELLED');
      });
    });

    describe('access', () => {
      let order: { id: string };
      beforeAll(async () => {
        order = (await newOrder([tests.FBS!.id])).order;
      });

      it('lets lab staff open any order of their hospital', async () => {
        await get(`/lab-orders/${order.id}`, tech).expect(200);
      });

      it('requires a care relationship (or an emergency reason) for other doctors', async () => {
        expect((await get(`/lab-orders/${order.id}`, c.doc2).expect(403)).body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
        await get(`/lab-orders/${order.id}?breakGlassReason=${encodeURIComponent('Covering the ward tonight')}`, c.doc2).expect(200);
        expect(await ctx.prisma.auditLog.count({ where: { action: 'clinical.break_glass' } })).toBeGreaterThan(0);
      });

      it('does not let staff of another hospital reach it', async () => {
        await ctx.http().get(`${API}/hospitals/${c.hospA.id}/lab-orders/${order.id}`).set(techB.auth()).expect(403);
        await ctx.http().get(`${API}/hospitals/${c.hospB.id}/lab-orders/${order.id}`).set(techB.auth()).expect(404);
      });

      it('requires sign-in', async () => {
        await ctx.http().get(`${H()}/lab-orders/${order.id}`).expect(401);
      });

      it('hides doctor review of an order with nothing verified', async () => {
        expect((await post(`/lab-orders/${order.id}/review`, c.doc).expect(409)).body.error.code).toBe('NOTHING_TO_REVIEW');
      });
    });
  });

  // ───────────────────────── Radiology ─────────────────────────
  describe('radiology', () => {
    let portal: Awaited<ReturnType<typeof portalPatient>>;
    let visitId: string;
    let chestId: string;
    let usgId: string;
    let radiologistStaffId: string;
    let radiographerStaffId: string;
    const inHours = (h: number) => new Date(Date.now() + h * 3600_000);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

    beforeAll(async () => {
      portal = await portalPatient(ctx);
      visitId = await walkIn(portal.patientId);
      radiologistStaffId = (await ctx.prisma.staff.findUniqueOrThrow({ where: { userId_hospitalId: { userId: radiologist.user.id, hospitalId: c.hospA.id } } })).id;
      radiographerStaffId = (await ctx.prisma.staff.findUniqueOrThrow({ where: { userId_hospitalId: { userId: radiographer.user.id, hospitalId: c.hospA.id } } })).id;
    });

    it('creates one order per examination', async () => {
      const res = await post(`/visits/${visitId}/radiology-orders`, c.doc, { serviceIds: [services['XR-CHEST'], services['USG-ABD']], clinicalIndication: 'Cough for 3 weeks; abdominal pain' }).expect(201);
      expect(res.body).toHaveLength(2);
      expect(res.body[0].orderNumber).toMatch(/^LUM-RO-\d{6}$/);
      [chestId, usgId] = res.body.map((o: { id: string }) => o.id);
      expect(res.body[1].service.preparationInstructions).toBe('Fast 6 hours');
    });

    it.each([
      ['no indication', () => ({ serviceIds: [services['XR-CHEST']] }), 400],
      ['the same examination twice', () => ({ serviceIds: [services['XR-CHEST'], services['XR-CHEST']], clinicalIndication: 'Cough' }), 400],
      ['an inactive examination', () => ({ serviceIds: [services['XR-KNEE']], clinicalIndication: 'Knee pain' }), 400],
    ])('rejects %s', async (_l, body, status) => {
      await post(`/visits/${visitId}/radiology-orders`, c.doc, body()).expect(status);
    });

    it('refuses a doctor who is not treating the visit, and radiology staff', async () => {
      await post(`/visits/${visitId}/radiology-orders`, c.doc2, { serviceIds: [services['XR-CHEST']], clinicalIndication: 'Cough' }).expect(403);
      await post(`/visits/${visitId}/radiology-orders`, radiographer, { serviceIds: [services['XR-CHEST']], clinicalIndication: 'Cough' }).expect(403);
    });

    it('shows open orders on the radiology worklist', async () => {
      const res = await get('/radiology/worklist', radiographer).expect(200);
      expect(res.body.map((o: { id: string }) => o.id)).toEqual(expect.arrayContaining([chestId, usgId]));
      await get('/radiology/worklist', c.reception).expect(403);
    });

    it('lists technicians and radiologists for assignment', async () => {
      const res = await get('/radiology/staff', radiographer).expect(200);
      expect(res.body.technicians.map((s: { staffId: string }) => s.staffId)).toContain(radiographerStaffId);
      expect(res.body.radiologists.map((s: { staffId: string }) => s.staffId)).toContain(radiologistStaffId);
      expect(res.body.technicians.map((s: { staffId: string }) => s.staffId)).not.toContain(c.doctor.staffId);
    });

    it('rejects a time in the past and an ineligible technician', async () => {
      expect((await post(`/radiology-orders/${chestId}/schedule`, radiographer, { scheduledAt: inHours(-2).toISOString() }).expect(400)).body.error.code).toBe('TIME_IN_PAST');
      expect((await post(`/radiology-orders/${chestId}/schedule`, radiographer, { scheduledAt: inHours(2).toISOString(), technicianStaffId: c.doctor.staffId }).expect(400)).body.error.code).toBe('STAFF_NOT_ELIGIBLE');
    });

    it('schedules the examination with a technician and radiologist', async () => {
      const res = await post(`/radiology-orders/${chestId}/schedule`, radiographer, { scheduledAt: inHours(2).toISOString(), technicianStaffId: radiographerStaffId, radiologistStaffId }).expect(201);
      expect(res.body).toMatchObject({ status: 'SCHEDULED', technician: { staffId: radiographerStaffId }, radiologist: { staffId: radiologistStaffId } });
    });

    describe('slot conflicts and urgent overrides', () => {
      let second: string;
      beforeAll(async () => {
        const v = await walkIn((await createPatient(ctx.prisma)).id);
        second = (await post(`/visits/${v}/radiology-orders`, c.doc, { serviceIds: [services['XR-CHEST']], clinicalIndication: 'Fall, rule out rib fracture' }).expect(201)).body[0].id;
      });

      it('refuses an overlapping slot on the same modality', async () => {
        const res = await post(`/radiology-orders/${second}/schedule`, radiographer, { scheduledAt: new Date(inHours(2).getTime() + 5 * 60_000).toISOString() }).expect(409);
        expect(res.body.error.code).toBe('SLOT_CONFLICT');
      });

      it('does not allow routine examinations to override', async () => {
        const res = await post(`/radiology-orders/${second}/schedule`, radiographer, { scheduledAt: inHours(2).toISOString(), overrideReason: 'Doctor asked' }).expect(409);
        expect(res.body.error.code).toBe('OVERRIDE_NOT_ALLOWED');
      });

      it('lets the ordering doctor raise the priority with a reason', async () => {
        await post(`/radiology-orders/${second}/priority`, c.doc2, { priority: 'URGENT', reason: 'Worsening pain' }).expect(403);
        const res = await post(`/radiology-orders/${second}/priority`, c.doc, { priority: 'URGENT', reason: 'Worsening pain' }).expect(201);
        expect(res.body).toMatchObject({ priority: 'URGENT', priorityReason: 'Worsening pain' });
        expect((await post(`/radiology-orders/${second}/priority`, c.doc, { priority: 'URGENT', reason: 'Worsening pain' }).expect(400)).body.error.code).toBe('NO_CHANGES');
      });

      it('lists the urgent order before routine ones', async () => {
        const res = await get('/radiology/worklist?modality=XRAY', radiographer).expect(200);
        expect(res.body[0].id).toBe(second);
      });

      it('fits an urgent examination into an occupied slot with an audited reason', async () => {
        const res = await post(`/radiology-orders/${second}/schedule`, radiographer, { scheduledAt: inHours(2).toISOString(), overrideReason: 'Suspected fracture, cannot wait' }).expect(201);
        expect(res.body.scheduleOverrideReason).toBe('Suspected fracture, cannot wait');
        expect(await ctx.prisma.auditLog.count({ where: { action: 'radiology.schedule.override', entityId: second } })).toBe(1);
      });

      it('allows the same time on a different modality', async () => {
        await post(`/radiology-orders/${usgId}/schedule`, radiographer, { scheduledAt: inHours(2).toISOString() }).expect(201);
      });

      it('lets the ordering doctor cancel before it starts, not another doctor', async () => {
        await post(`/radiology-orders/${second}/cancel`, c.doc2, { reason: 'Not needed now' }).expect(403);
        const res = await post(`/radiology-orders/${second}/cancel`, c.doc, { reason: 'Pain settled' }).expect(201);
        expect(res.body.status).toBe('CANCELLED');
        await post(`/radiology-orders/${second}/schedule`, radiographer, { scheduledAt: inHours(3).toISOString() }).expect(409);
      });
    });

    it('refuses a report before the examination is done', async () => {
      await put(`/radiology-orders/${chestId}/report`, radiologist, { findings: 'x' }).expect(409);
    });

    it('refuses attachments before the examination starts', async () => {
      await ctx.http().post(`${H()}/radiology-orders/${chestId}/attachments`).set(radiographer.auth()).attach('file', png, { filename: 'a.png', contentType: 'image/png' }).expect(409);
    });

    it('starts and completes the examination', async () => {
      expect((await post(`/radiology-orders/${chestId}/start`, radiographer).expect(201)).body.status).toBe('IN_PROGRESS');
      await post(`/radiology-orders/${chestId}/start`, radiographer).expect(409);
      await post(`/radiology-orders/${chestId}/cancel`, c.doc, { reason: 'Changed my mind' }).expect(409);
      expect((await post(`/radiology-orders/${chestId}/complete`, radiographer).expect(201)).body.status).toBe('COMPLETED');
    });

    describe('attachments', () => {
      let attachmentId: string;

      it('accepts an image whose contents match its type', async () => {
        const res = await ctx.http().post(`${H()}/radiology-orders/${chestId}/attachments`).set(radiographer.auth()).attach('file', png, { filename: 'chest pa.png', contentType: 'image/png' }).expect(201);
        expect(res.body.attachments).toHaveLength(1);
        attachmentId = res.body.attachments[0].id;
        const row = await ctx.prisma.radiologyAttachment.findUniqueOrThrow({ where: { id: attachmentId } });
        expect(row.sha256).toHaveLength(64);
        expect(row.storageKey).toMatch(/^radiology\//);
      });

      it.each([
        ['a disallowed type', { filename: 'a.txt', contentType: 'text/plain' }, Buffer.from('hello'), 'FILE_TYPE_NOT_ALLOWED'],
        ['a PDF that is really a PNG', { filename: 'a.pdf', contentType: 'application/pdf' }, Buffer.alloc(80, 1), 'FILE_TYPE_MISMATCH'],
      ])('rejects %s', async (_l, opts, data, code) => {
        const res = await ctx.http().post(`${H()}/radiology-orders/${chestId}/attachments`).set(radiographer.auth()).attach('file', data, opts).expect(400);
        expect(res.body.error.code).toBe(code);
      });

      it('requires a file', async () => {
        expect((await ctx.http().post(`${H()}/radiology-orders/${chestId}/attachments`).set(radiographer.auth()).expect(400)).body.error.code).toBe('FILE_REQUIRED');
      });

      it('refuses uploads from doctors', async () => {
        await ctx.http().post(`${H()}/radiology-orders/${chestId}/attachments`).set(c.doc.auth()).attach('file', png, { filename: 'a.png', contentType: 'image/png' }).expect(403);
      });

      it('streams the file to radiology staff with no-store headers, and audits it', async () => {
        const res = await ctx.http().get(`${H()}/radiology-attachments/${attachmentId}/download`).set(radiographer.auth()).buffer(true).parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (d: Buffer) => chunks.push(d));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        }).expect(200);
        expect(Buffer.compare(res.body as Buffer, png)).toBe(0);
        expect(res.headers['cache-control']).toBe('private, no-store');
        expect(res.headers['content-disposition']).toContain('attachment;');
        expect(await ctx.prisma.auditLog.count({ where: { action: 'document.downloaded', entityId: attachmentId } })).toBe(1);
      });

      it('lets the treating doctor download, not a doctor without a care relationship', async () => {
        await ctx.http().get(`${H()}/radiology-attachments/${attachmentId}/download`).set(c.doc.auth()).expect(200);
        await ctx.http().get(`${H()}/radiology-attachments/${attachmentId}/download`).set(c.doc2.auth()).expect(403);
      });

      it('keeps attachments in the database permanently', async () => {
        await expect(ctx.prisma.radiologyAttachment.delete({ where: { id: attachmentId } })).rejects.toThrow();
      });

      it('does not let the patient download before the report is verified', async () => {
        await ctx.http().get(`${API}/patients/me/radiology-attachments/${attachmentId}/download`).set(portal.auth()).expect(404);
      });
    });

    describe('report', () => {
      it('saves a draft and requires an impression to submit', async () => {
        const res = await put(`/radiology-orders/${chestId}/report`, radiologist, { findings: 'Lungs clear. No effusion.' }).expect(200);
        expect(res.body.reports[0]).toMatchObject({ version: 1, status: 'DRAFT' });
        await put(`/radiology-orders/${chestId}/report`, radiologist, { submit: true }).expect(400);
      });

      it('refuses report writing by the radiographer', async () => {
        await put(`/radiology-orders/${chestId}/report`, radiographer, { findings: 'x' }).expect(403);
      });

      it('submits the report', async () => {
        const res = await put(`/radiology-orders/${chestId}/report`, radiologist, { impression: 'Normal chest radiograph.', submit: true }).expect(200);
        expect(res.body.status).toBe('REPORTED');
        expect(res.body.reports[0].status).toBe('SUBMITTED');
      });

      it('hides the unverified report from the doctor and the patient', async () => {
        const res = await get(`/visits/${visitId}/investigations`, c.doc).expect(200);
        expect(res.body.radiology.find((o: { id: string }) => o.id === chestId).reports).toEqual([]);
        expect((await ctx.http().get(`${API}/patients/me/radiology-reports`).set(portal.auth()).expect(200)).body).toEqual([]);
      });

      it('refuses verification by the radiographer', async () => {
        await post(`/radiology-orders/${chestId}/verify`, radiographer).expect(403);
      });

      it('verifies and releases with a report number', async () => {
        const res = await post(`/radiology-orders/${chestId}/verify`, radiologist).expect(201);
        expect(res.body).toMatchObject({ status: 'VERIFIED', releasedVersion: 1 });
        expect(res.body.reportNumber).toMatch(/^LUM-RR-\d{6}$/);
        expect(res.body.reports[0]).toMatchObject({ status: 'FINAL' });
        await post(`/radiology-orders/${chestId}/verify`, radiologist).expect(409);
      });

      it('saves a PDF copy of the verified scan report', async () => {
        await ctx.app.get(OutboxWorker).drain();
        expect(await ctx.prisma.document.findMany({ where: { sourceId: chestId, kind: 'RADIOLOGY_REPORT' } })).toEqual([expect.objectContaining({ version: 1, status: 'CURRENT' })]);
      });

      it('freezes the final report', async () => {
        await put(`/radiology-orders/${chestId}/report`, radiologist, { impression: 'Changed' }).expect(409);
        await expect(ctx.prisma.radiologyReport.updateMany({ where: { orderId: chestId }, data: { impression: 'Tampered' } })).rejects.toThrow(/final radiology report/);
      });

      it('shows the verified report and files in the portal', async () => {
        const list = await ctx.http().get(`${API}/patients/me/radiology-reports`).set(portal.auth()).expect(200);
        expect(list.body).toHaveLength(1);
        const detail = await ctx.http().get(`${API}/patients/me/radiology-reports/${chestId}`).set(portal.auth()).expect(200);
        expect(detail.body.report).toMatchObject({ version: 1, impression: 'Normal chest radiograph.' });
        expect(detail.body.attachments).toHaveLength(1);
        await ctx.http().get(`${API}/patients/me/radiology-attachments/${detail.body.attachments[0].id}/download`).set(portal.auth()).expect(200);
        const other = await portalPatient(ctx);
        await ctx.http().get(`${API}/patients/me/radiology-reports/${chestId}`).set(other.auth()).expect(404);
        await ctx.http().get(`${API}/patients/me/radiology-attachments/${detail.body.attachments[0].id}/download`).set(other.auth()).expect(404);
      });

      it('appears in the doctor inbox until reviewed', async () => {
        expect((await get('/doctor/results', c.doc).expect(200)).body.radiology.some((o: { id: string }) => o.id === chestId)).toBe(true);
        await post(`/radiology-orders/${chestId}/review`, c.doc2).expect(403);
        await post(`/radiology-orders/${chestId}/review`, c.doc).expect(201);
        expect((await get('/doctor/results', c.doc).expect(200)).body.radiology.some((o: { id: string }) => o.id === chestId)).toBe(false);
      });

      it('corrects with a new version, keeping the number and the released version until re-verified', async () => {
        await post(`/radiology-orders/${chestId}/correct`, radiologist, { reason: 'x' }).expect(400);
        const res = await post(`/radiology-orders/${chestId}/correct`, radiologist, { reason: 'Missed a small nodule' }).expect(201);
        expect(res.body).toMatchObject({ status: 'COMPLETED', reportVersion: 2, releasedVersion: 1, correctionInProgress: true });
        const detail = await ctx.http().get(`${API}/patients/me/radiology-reports/${chestId}`).set(portal.auth()).expect(200);
        expect(detail.body).toMatchObject({ underCorrection: true, report: { version: 1 } });
        await put(`/radiology-orders/${chestId}/report`, radiologist, { impression: 'Small 4 mm nodule in the right upper zone; follow-up CT advised.', submit: true }).expect(200);
        const verified = await post(`/radiology-orders/${chestId}/verify`, radiologist).expect(201);
        expect(verified.body).toMatchObject({ releasedVersion: 2, reportNumber: res.body.reportNumber });
        const after = await ctx.http().get(`${API}/patients/me/radiology-reports/${chestId}`).set(portal.auth()).expect(200);
        expect(after.body).toMatchObject({ underCorrection: false, report: { version: 2, correctionReason: 'Missed a small nodule' } });
      });

      it('builds radiology events into the timeline', async () => {
        const res = await get(`/patients/${portal.patientId}/timeline?kinds=radiology`, c.doc).expect(200);
        const ev = res.body.events.map((e: { event: string }) => e.event);
        expect(ev).toEqual(expect.arrayContaining(['radiology.order.created', 'radiology.order.performed', 'radiology.report.verified', 'radiology.report.reviewed']));
      });
    });
  });
});
