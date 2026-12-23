import { OutboxWorker } from '../src/notifications/outbox.worker';
import type { EmailMessage } from '../src/notifications/email.provider';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, portalPatient, setupClinic, tomorrowLocal, type Actor, type Clinic } from './helpers/scheduling';

/** One patient, end to end: reception → doctor → lab and scan → doctor again → pharmacy, with an email at each step. */
describe('Patient journey (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let worker: OutboxWorker;
  let tech: Actor;
  let verifier: Actor;
  let radiographer: Actor;
  let radiologist: Actor;
  let pharmacist: Actor;
  let p: Awaited<ReturnType<typeof portalPatient>>;
  let visitId: string;
  let appointmentId: string;
  let consultationId: string;
  let labOrder: { id: string; items: Array<{ id: string }> };
  let scanId: string;
  let dispensationId: string;
  let medicineId: string;
  let testId: string;
  let parameterId: string;
  let serviceId: string;

  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const get = (path: string, a: Actor) => ctx.http().get(`${H()}${path}`).set(a.auth());
  const post = (path: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${path}`).set(a.auth()).send(body as object);
  const role = async (roles: string[]) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles }] }));
  /** Emails sent to the patient since the last call, by event. */
  const mails = async () => {
    ctx.email.sent.length = 0;
    await worker.drain();
    return new Map<string, EmailMessage>(ctx.email.sent.filter((m) => m.to === p.email).map((m) => [m.template.replace('notification:', ''), m]));
  };
  const doctorStage = async (id = visitId) => ((await get('/doctor/worklist', c.doc).expect(200)).body.visits as Array<{ visitId: string; journey: { stage: string; testsOrdered: number; testsDone: number } }>).find((v) => v.visitId === id)!.journey;
  const queueStage = async () => ((await get('/queue', c.reception).expect(200)).body.items as Array<{ visitId: string; journey: { stage: string } }>).find((v) => v.visitId === visitId)!.journey.stage;
  const isPdf = (m: EmailMessage | undefined, name: RegExp) => {
    const a = m?.attachments?.find((x) => name.test(x.fileName));
    expect(a?.contentType).toBe('application/pdf');
    expect(a!.content.subarray(0, 5).toString()).toBe('%PDF-');
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    worker = ctx.app.get(OutboxWorker);
    [tech, verifier, radiographer, radiologist, pharmacist] = [await role(['LAB_TECHNICIAN']), await role(['LAB_VERIFIER']), await role(['RADIOLOGY_STAFF']), await role(['RADIOLOGIST']), await role(['PHARMACIST'])];
    const inv = await role(['INVENTORY_MANAGER']);
    const warehouseId = (await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospA.id, code: 'PHARM', name: 'Pharmacy', type: 'PHARMACY' } })).id;
    medicineId = (await post('/medicines', inv, { code: 'PCM500', genericName: 'Paracetamol', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2 }).expect(201)).body.id;
    const supplierId = (await post('/suppliers', inv, { name: 'Test Pharma' }).expect(201)).body.id;
    await post('/inventory/receipts', inv, { warehouseId, supplierId, items: [{ medicineId, batchNumber: 'B1', expiryDate: '2030-01-31', quantity: 100, purchasePrice: 1, sellingPrice: 2 }] }).expect(201);
    const t = (await post('/lab/tests', c.admin, { code: 'FBS', name: 'Fasting blood sugar', category: 'Biochemistry', specimenType: 'Plasma', price: 120, parameters: [{ code: 'GLU', name: 'Glucose', unit: 'mg/dL', ranges: [{ low: 70, high: 99 }] }] }).expect(201)).body;
    testId = t.id;
    parameterId = t.parameters[0].id;
    serviceId = (await post('/radiology/services', c.admin, { code: 'CXR', name: 'Chest X-ray', modality: 'XRAY', price: 400, durationMinutes: 10, preparationInstructions: 'Remove metal objects' }).expect(201)).body.id;
    p = await portalPatient(ctx);
    await worker.drain();
  });
  afterAll(() => ctx.close());

  it('1. reception checks the patient in: waiting, and the token is emailed', async () => {
    const a = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body;
    visitId = a.visit.id;
    appointmentId = a.id;
    expect((await doctorStage()).stage).toBe('WAITING');
    // The nurse sees who still needs vitals; the doctor sees when they are done.
    const vitals = async () => [((await get('/queue', c.reception).expect(200)).body.items as Array<{ visitId: string; vitalsRecorded: boolean }>).find((v) => v.visitId === visitId)!.vitalsRecorded, ((await get('/doctor/worklist', c.doc).expect(200)).body.visits as Array<{ visitId: string; vitalsRecorded: boolean }>).find((v) => v.visitId === visitId)!.vitalsRecorded];
    expect(await vitals()).toEqual([false, false]);
    const nurse = await role(['NURSE']);
    const v = (await post(`/patients/${p.patientId}/vitals`, nurse, { visitId, pulseBpm: 80 }).expect(201)).body;
    expect(await vitals()).toEqual([true, true]);
    await ctx.prisma.vital.update({ where: { id: v.id }, data: { enteredInError: true, errorReason: 'Wrong patient', errorMarkedAt: new Date(), errorMarkedById: c.doctor.staffId } });
    expect(await vitals()).toEqual([false, false]);
    expect((await mails()).get('patient.checked_in')?.text).toMatch(/token number is \d+/);
  });

  it('2. the doctor orders a test and a scan: the patient moves to lab / scan and is told where to go', async () => {
    consultationId = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body.id;
    expect((await doctorStage()).stage).toBe('WITH_DOCTOR');
    labOrder = (await post(`/visits/${visitId}/lab-orders`, c.doc, { testIds: [testId] }).expect(201)).body;
    scanId = (await post(`/visits/${visitId}/radiology-orders`, c.doc, { serviceIds: [serviceId], clinicalIndication: 'Cough for two weeks' }).expect(201)).body[0].id;
    expect(await doctorStage()).toEqual({ stage: 'AT_TESTS', testsOrdered: 2, testsDone: 0 });
    expect(await queueStage()).toBe('AT_TESTS');
    const m = await mails();
    expect(m.get('lab.order.created')?.text).toContain('Fasting blood sugar');
    expect(m.get('radiology.order.created')?.text).toContain('Remove metal objects');
    // The doctor's reason for the scan is not repeated to the patient.
    expect(m.get('radiology.order.created')?.text).not.toContain('Cough');
  });

  it('3. the visit cannot be closed by mistake while tests are pending', async () => {
    await ctx.http().patch(`${H()}/consultations/${consultationId}`).set(c.doc.auth()).send({ chiefComplaint: 'Cough', assessment: 'Under investigation' }).expect(200);
    expect((await post(`/consultations/${consultationId}/finalize`, c.doc).expect(409)).body.error.code).toBe('TESTS_PENDING');
    expect((await post(`/appointments/${appointmentId}/status`, c.reception, { status: 'COMPLETED' }).expect(409)).body.error.code).toBe('CONSULTATION_OPEN');
    expect((await ctx.prisma.visit.findUniqueOrThrow({ where: { id: visitId } })).status).toBe('OPEN');
  });

  it('4. the lab report is emailed as a PDF; the patient is still at the scan', async () => {
    const item = labOrder.items[0]!.id;
    await post(`/lab-orders/${labOrder.id}/samples`, tech, { itemIds: [item], specimenType: 'Plasma' }).expect(201);
    const sampleId = (await ctx.prisma.labSample.findFirstOrThrow({ where: { orderId: labOrder.id } })).id;
    await post(`/lab-samples/${sampleId}/receive`, tech).expect(201);
    const entered = await ctx.http().put(`${H()}/lab-order-items/${item}/results`).set(tech.auth()).send({ results: [{ parameterId, value: '142' }], submit: true });
    expect([200, 201]).toContain(entered.status);
    await post(`/lab-order-items/${item}/verify`, verifier, { release: true }).expect(201);
    expect(await doctorStage()).toEqual({ stage: 'AT_TESTS', testsOrdered: 2, testsDone: 1 });
    const mail = (await mails()).get('lab.report.released');
    isPdf(mail, /^Laboratory report/);
    // The value is in the attached report only.
    expect(mail!.text).not.toContain('142');
  });

  it('5. the scan time and report are emailed, and the patient returns to the doctor\'s list', async () => {
    await post(`/radiology-orders/${scanId}/schedule`, radiographer, { scheduledAt: `${tomorrowLocal()}T10:00:00+05:30` }).expect(201);
    expect((await mails()).get('radiology.order.scheduled')?.text).toMatch(/at 10:00/);
    await post(`/radiology-orders/${scanId}/start`, radiographer).expect(201);
    await post(`/radiology-orders/${scanId}/complete`, radiographer).expect(201);
    const rep = await ctx.http().put(`${H()}/radiology-orders/${scanId}/report`).set(radiologist.auth()).send({ findings: 'Clear lung fields', impression: 'Normal study', submit: true });
    expect([200, 201]).toContain(rep.status);
    await post(`/radiology-orders/${scanId}/verify`, radiologist).expect(201);
    expect(await doctorStage()).toEqual({ stage: 'RESULTS_READY', testsOrdered: 2, testsDone: 2 });
    expect(await queueStage()).toBe('RESULTS_READY');
    isPdf((await mails()).get('radiology.report.released'), /^Radiology report/);
  });

  it('6. the doctor reviews, prescribes and closes: the summary and prescription are emailed', async () => {
    await post(`/lab-orders/${labOrder.id}/review`, c.doc).expect(201);
    await post(`/radiology-orders/${scanId}/review`, c.doc).expect(201);
    expect((await doctorStage()).stage).toBe('WITH_DOCTOR');
    // The doctor sees the pharmacy's live stock and picks from it.
    const seen = (await get('/pharmacy/formulary?q=paracet&inStock=true', c.doc).expect(200)).body;
    expect(seen).toMatchObject([{ id: medicineId, genericName: 'Paracetamol', available: 100 }]);
    const rx = (await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [{ medicineId, medicineName: 'Paracetamol', strength: '500 mg', dose: '1 tablet', route: 'Oral', frequency: 'Twice a day', durationDays: 5, quantity: 10 }] }).expect(201)).body;
    // Closing the file finalizes the draft and puts it at the pharmacy with a token.
    const closed = (await post(`/consultations/${consultationId}/finalize`, c.doc, { finalizePrescription: true }).expect(201)).body;
    expect(closed.pharmacy).toEqual({ tokens: [expect.any(Number)], waiting: 0 });
    expect((await doctorStage()).stage).toBe('AT_PHARMACY');
    const m = await mails();
    isPdf(m.get('prescription.created'), /^Prescription/);
    isPdf(m.get('consultation.finalized'), /^Visit summary/);
    // The pharmacy sees it with no one sending it over.
    const q = (await get('/pharmacy/queue', pharmacist).expect(200)).body;
    const mine = q.dispensations.find((x: { prescription: { id: string } }) => x.prescription.id === rx.id);
    expect(mine).toMatchObject({ status: 'QUEUED', token: closed.pharmacy.tokens[0], createdBy: expect.any(String) });
    dispensationId = mine.id;
    const s = (await get(`/pharmacy/dispensations/${dispensationId}/suggestions`, pharmacist).expect(200)).body[mine.items[0].id];
    expect(s[0]).toMatchObject({ id: medicineId, chosenByDoctor: true });
    expect(m.get('pharmacy.token.created')?.text).toMatch(/pharmacy token is \d+/);
  });

  it('7. the pharmacy prepares and hands over: the journey is done', async () => {
    const d = (await get(`/pharmacy/dispensations/${dispensationId}`, pharmacist).expect(200)).body;
    await post(`/pharmacy/dispensations/${dispensationId}/prepare`, pharmacist, { items: [{ itemId: d.items[0].id, medicineId, quantity: 10 }] }).expect(201);
    expect((await doctorStage()).stage).toBe('MEDICINES_READY');
    expect((await mails()).has('pharmacy.medicine.ready')).toBe(true);
    await post(`/pharmacy/dispensations/${dispensationId}/dispense`, pharmacist).expect(201);
    expect((await doctorStage()).stage).toBe('DONE');
    expect((await mails()).get('pharmacy.dispensed')?.text).toContain('Paracetamol 500 mg × 10');
  });

  it('8. billing sees the finished patient with everything still to pay, until it is paid', async () => {
    const billing = await role(['BILLING_STAFF']);
    const row = async () => ((await get('/billing/due', billing).expect(200)).body.items as Array<Record<string, unknown> & { visitId: string }>).find((i) => i.visitId === visitId);
    const charges = (await get(`/billing/visits/${visitId}/charges`, billing).expect(200)).body.charges as Array<{ sourceType: string; lineTotal: number }>;
    expect(charges.map((x) => x.sourceType).sort()).toEqual(expect.arrayContaining(['LAB_TEST', 'MEDICINE', 'RADIOLOGY']));
    const total = charges.reduce((s, x) => s + x.lineTotal, 0);
    expect(await row()).toMatchObject({ unbilled: total, onInvoices: 0, due: total, draftInvoiceId: null, journey: { stage: 'DONE' } });
    const inv = (await post('/billing/invoices', billing, { patientId: p.patientId, visitId }).expect(201)).body;
    expect(await row()).toMatchObject({ unbilled: 0, onInvoices: total, due: total, draftInvoiceId: inv.id });
    await post(`/billing/invoices/${inv.id}/finalize`, billing).expect(201);
    expect(await row()).toMatchObject({ draftInvoiceId: null, openInvoiceId: inv.id });
    await post(`/billing/invoices/${inv.id}/payments`, billing, { amount: total, method: 'UPI', reference: 'UPI-JOURNEY', idempotencyKey: 'journey-pay-1' }).expect(201);
    expect(await row()).toBeUndefined();
  });

  it('keeps clinical details out of the stored messages, and records that documents were emailed', async () => {
    const rows = await ctx.prisma.notification.findMany({ where: { patientId: p.patientId }, include: { deliveries: true } });
    for (const r of rows) expect(`${r.title} ${r.body} ${JSON.stringify(r.vars)}`).not.toMatch(/paracetamol|blood sugar|x-ray|142/i);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'document.emailed', metadata: { path: ['patientId'], equals: p.patientId } } })).toBe(4);
  });

  it('closes with tests pending only when the doctor says so, and sends no summary the doctor withheld', async () => {
    const other = await portalPatient(ctx);
    const v = (await post('/appointments', c.reception, { patientId: other.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const con = (await post(`/visits/${v}/consultation`, c.doc).expect(201)).body.id;
    await post(`/visits/${v}/lab-orders`, c.doc, { testIds: [testId] }).expect(201);
    await ctx.http().patch(`${H()}/consultations/${con}`).set(c.doc.auth()).send({ chiefComplaint: 'Check-up', assessment: 'Well' }).expect(200);
    await post(`/consultations/${con}/finalize`, c.doc, { releasedToPatient: false, closeWithPendingTests: true }).expect(201);
    expect((await doctorStage(v)).stage).toBe('DONE');
    ctx.email.sent.length = 0;
    await worker.drain();
    expect(ctx.email.sent.filter((m) => m.to === other.email).map((m) => m.template)).not.toContain('notification:consultation.finalized');
    expect(await ctx.prisma.document.count({ where: { patientId: other.patientId, kind: 'CONSULTATION_SUMMARY' } })).toBe(0);
  });
});
