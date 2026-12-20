import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

type Entry = { fullUrl: string; resource: { resourceType: string; id: string } & Record<string, unknown> };

/** Every reference in the Bundle must point at an entry inside it. */
function danglingRefs(bundle: { entry: Entry[] }): string[] {
  const urls = new Set(bundle.entry.map((e) => e.fullUrl));
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'reference' && typeof x === 'string' && !urls.has(x)) out.push(x);
        else walk(x);
      }
    }
  };
  bundle.entry.forEach((e) => walk(e.resource));
  return out;
}

describe('Interoperability: FHIR export and imaging archive (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let pacs: Server;
  const pacsRequests: IncomingMessage[] = [];
  let pacsAnswer: { status: number; body: unknown } = { status: 200, body: [] };
  let p: Awaited<ReturnType<typeof portalPatient>>;
  let nurse: Actor;
  let radiographer: Actor;
  let visitId: string;
  let withheldVisit: string;
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const get = (path: string, a: Actor, hid?: string) => ctx.http().get(`${H(hid)}${path}`).set(a.auth());
  const post = (path: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${path}`).set(a.auth()).send(body as object);
  const patch = (path: string, a: Actor, body: unknown = {}) => ctx.http().patch(`${H()}${path}`).set(a.auth()).send(body as object);
  const role = async (roles: string[], hospitalId = c.hospA.id) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles }] }));
  const kinds = (b: { entry: Entry[] }) => b.entry.map((e) => e.resource.resourceType);
  const of = (b: { entry: Entry[] }, t: string) => b.entry.filter((e) => e.resource.resourceType === t).map((e) => e.resource);

  beforeAll(async () => {
    // A stand-in imaging archive that answers DICOMweb QIDO-RS study searches.
    pacs = createServer((req, res) => {
      pacsRequests.push(req);
      res.writeHead(pacsAnswer.status, { 'Content-Type': 'application/dicom+json' });
      res.end(pacsAnswer.status === 204 ? undefined : JSON.stringify(pacsAnswer.body));
    });
    await new Promise<void>((r) => pacs.listen(0, '127.0.0.1', r));
    process.env.DICOMWEB_URL = `http://127.0.0.1:${(pacs.address() as AddressInfo).port}/dicom-web/`;
    process.env.DICOMWEB_TOKEN = 'pacs-test-token';
    process.env.DICOMWEB_VIEWER_URL = 'https://viewer.example/study/{studyUid}';
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    nurse = await role(['NURSE']);
    radiographer = await role(['RADIOLOGY_STAFF']);
    p = await portalPatient(ctx);

    // A finished visit: vitals, a diagnosis, an allergy and a finalized prescription.
    visitId = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    await post(`/patients/${p.patientId}/vitals`, nurse, { visitId, temperatureC: 37.8, pulseBpm: 96, systolicMmHg: 150, diastolicMmHg: 95, spo2Percent: 97, weightKg: 70, heightCm: 170 }).expect(201);
    const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body as { id: string };
    await patch(`/consultations/${con.id}`, c.doc, { chiefComplaint: 'Headache', assessment: 'Hypertension' }).expect(200);
    await post(`/consultations/${con.id}/diagnoses`, c.doc, { description: 'Essential hypertension', icdCode: 'I10', type: 'FINAL', isPrimary: true }).expect(201);
    await post(`/patients/${p.patientId}/allergies`, c.doc, { allergen: 'Penicillin', category: 'DRUG', reaction: 'Rash', severity: 'SEVERE' }).expect(201);
    const rx = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [{ medicineName: 'Amlodipine', strength: '5 mg', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: 'Once a day', durationDays: 30, quantity: 30, timing: 'AFTER_FOOD' }] }).expect(201)).body.id;
    await post(`/prescriptions/${rx}/finalize`, c.doc).expect(201);
    await post(`/consultations/${con.id}/finalize`, c.doc).expect(201);

    // A second visit whose notes the doctor withheld from the patient.
    withheldVisit = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const con2 = (await post(`/visits/${withheldVisit}/consultation`, c.doc).expect(201)).body as { id: string };
    await patch(`/consultations/${con2.id}`, c.doc, { chiefComplaint: 'Low mood', assessment: 'Sensitive' }).expect(200);
    await post(`/consultations/${con2.id}/diagnoses`, c.doc, { description: 'Withheld condition', type: 'PROVISIONAL' }).expect(201);
    await post(`/consultations/${con2.id}/finalize`, c.doc, { releasedToPatient: false }).expect(201);
  });
  afterAll(async () => {
    await ctx.close();
    await new Promise((r) => pacs.close(r));
    delete process.env.DICOMWEB_URL;
    delete process.env.DICOMWEB_TOKEN;
    delete process.env.DICOMWEB_VIEWER_URL;
  });

  describe('staff FHIR export', () => {
    it('returns a FHIR R4 Bundle with the visit, vitals, diagnosis, allergy and medicine', async () => {
      const res = await get(`/patients/${p.patientId}/fhir`, c.doc).expect(200);
      expect(res.headers['content-type']).toMatch(/^application\/fhir\+json/);
      const b = res.body as { resourceType: string; type: string; entry: Entry[] };
      expect(b).toMatchObject({ resourceType: 'Bundle', type: 'collection' });
      expect(danglingRefs(b)).toEqual([]);
      expect(new Set(b.entry.map((e) => e.fullUrl)).size).toBe(b.entry.length);
      const [patient] = of(b, 'Patient');
      expect(patient).toMatchObject({ id: p.patientId, identifier: [{ system: 'https://hms.lumiodigital.store/fhir/sid/patient-id' }] });
      expect(of(b, 'Encounter').length).toBeGreaterThanOrEqual(2);
      const codes = of(b, 'Observation').flatMap((o) => ((o.code as { coding?: Array<{ code: string }> }).coding ?? []).map((x) => x.code));
      expect(codes.sort()).toEqual(['29463-7', '59408-5', '8302-2', '8310-5', '85354-9', '8867-4'].sort());
      const bp = of(b, 'Observation').find((o) => JSON.stringify(o.code).includes('85354-9'))!;
      expect(bp.component).toEqual([
        expect.objectContaining({ valueQuantity: expect.objectContaining({ value: 150, code: 'mm[Hg]' }) }),
        expect.objectContaining({ valueQuantity: expect.objectContaining({ value: 95 }) }),
      ]);
      expect(of(b, 'Condition').map((x) => (x.code as { text: string }).text).sort()).toEqual(['Essential hypertension', 'Withheld condition']);
      expect(of(b, 'Condition').find((x) => (x.code as { text: string }).text === 'Essential hypertension')).toMatchObject({ code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10', code: 'I10' }] } });
      expect(of(b, 'AllergyIntolerance')).toEqual([expect.objectContaining({ criticality: 'high', category: ['medication'], code: { text: 'Penicillin' } })]);
      expect(of(b, 'MedicationRequest')).toEqual([expect.objectContaining({ status: 'active', intent: 'order', medicationCodeableConcept: { text: 'Amlodipine 5 mg Tablet' } })]);
      expect(kinds(b)).not.toContain('DiagnosticReport');
    });

    it('is audited', async () => {
      const a = await ctx.prisma.auditLog.findFirst({ where: { action: 'patient.fhir_exported', entityId: p.patientId, actorUserId: c.doc.user.id } });
      expect(a?.metadata).toMatchObject({ access: 'care' });
    });

    it('needs clinical access and a care relationship (or an audited emergency reason)', async () => {
      await get(`/patients/${p.patientId}/fhir`, c.reception).expect(403);
      const stranger = await role(['DOCTOR']);
      expect((await get(`/patients/${p.patientId}/fhir`, stranger).expect(403)).body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
      await get(`/patients/${p.patientId}/fhir?breakGlassReason=${encodeURIComponent('Unconscious patient in emergency')}`, stranger).expect(200);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.fhir_exported', actorUserId: stranger.user.id } })).toBe(1);
    });

    it("another hospital's staff get only that hospital's records", async () => {
      const docB = await role(['DOCTOR'], c.hospB.id);
      const b = (await get(`/patients/${p.patientId}/fhir?breakGlassReason=${encodeURIComponent('Transferred patient, emergency')}`, docB, c.hospB.id).expect(200)).body as { entry: Entry[] };
      expect(kinds(b)).toEqual(['Patient']);
    });
  });

  describe('patient FHIR export', () => {
    it('gives the patient only what was released to them', async () => {
      const res = await ctx.http().get(`${API}/patients/me/fhir`).set(p.auth()).expect(200);
      expect(res.headers['content-disposition']).toContain('my-health-record.fhir.json');
      const b = res.body as { entry: Entry[] };
      expect(danglingRefs(b)).toEqual([]);
      expect(of(b, 'Condition').map((x) => (x.code as { text: string }).text)).toEqual(['Essential hypertension']);
      expect(JSON.stringify(b)).not.toContain('Withheld condition');
      expect(of(b, 'MedicationRequest')).toHaveLength(1);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.fhir_exported', actorUserId: p.userId } })).toBe(1);
    });

    it('a patient cannot export someone else, and staff cannot use the patient route', async () => {
      const other = await portalPatient(ctx);
      const b = (await ctx.http().get(`${API}/patients/me/fhir`).set(other.auth()).expect(200)).body as { entry: Entry[] };
      expect(of(b, 'Patient')[0]!.id).toBe(other.patientId);
      expect(kinds(b)).toEqual(['Patient']);
      await ctx.http().get(`${API}/patients/me/fhir`).set(c.doc.auth()).expect(403);
    });
  });

  describe('imaging archive (DICOMweb)', () => {
    let orderId: string;
    let orderNumber: string;
    beforeAll(async () => {
      const svc = (await post('/radiology/services', c.admin, { code: 'XR-CH', name: 'X-ray chest PA', modality: 'XRAY', price: 400, durationMinutes: 10 }).expect(201)).body.id;
      // Scans are ordered during an open visit.
      const open = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
      await post(`/visits/${open}/consultation`, c.doc).expect(201);
      const [o] = (await post(`/visits/${open}/radiology-orders`, c.doc, { serviceIds: [svc], clinicalIndication: 'Cough for 3 weeks' }).expect(201)).body;
      orderId = o.id;
      orderNumber = o.orderNumber;
    });

    it('lists the studies the archive holds for the order, with viewer links', async () => {
      pacsRequests.length = 0;
      pacsAnswer = {
        status: 200,
        body: [
          { '0020000D': { vr: 'UI', Value: ['1.2.840.113619.2.55.3.1'] }, '00080020': { vr: 'DA', Value: ['20261220'] }, '00081030': { vr: 'LO', Value: ['CHEST PA'] }, '00080061': { vr: 'CS', Value: ['DX'] }, '00201208': { vr: 'IS', Value: [2] } },
          { '0020000D': { vr: 'UI', Value: ['not a uid; drop table'] } },
        ],
      };
      const res = await get(`/radiology/orders/${orderId}/pacs-studies`, radiographer).expect(200);
      expect(res.body).toEqual({
        connected: true,
        studies: [{ studyInstanceUid: '1.2.840.113619.2.55.3.1', studyDate: '2026-12-20', description: 'CHEST PA', modalities: ['DX'], instances: 2, viewerUrl: 'https://viewer.example/study/1.2.840.113619.2.55.3.1' }],
      });
      const req = pacsRequests[0]!;
      const u = new URL(req.url!, 'http://x');
      expect(u.pathname).toBe('/dicom-web/studies');
      expect(u.searchParams.get('AccessionNumber')).toBe(orderNumber);
      expect(u.searchParams.get('PatientID')).toBe((await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p.patientId } })).globalPatientId);
      expect(req.headers.authorization).toBe('Bearer pacs-test-token');
      expect(req.headers.accept).toBe('application/dicom+json');
    });

    it('no studies, and an archive that fails, are reported honestly', async () => {
      pacsAnswer = { status: 204, body: null };
      expect((await get(`/radiology/orders/${orderId}/pacs-studies`, radiographer).expect(200)).body).toEqual({ connected: true, studies: [] });
      pacsAnswer = { status: 500, body: { error: 'down' } };
      expect((await get(`/radiology/orders/${orderId}/pacs-studies`, radiographer).expect(502)).body.error.code).toBe('PACS_UNAVAILABLE');
    });

    it('is limited to radiology readers at the order\'s hospital', async () => {
      await get(`/radiology/orders/${orderId}/pacs-studies`, c.reception).expect(403);
      const radB = await role(['RADIOLOGY_STAFF'], c.hospB.id);
      await get(`/radiology/orders/${orderId}/pacs-studies`, radB, c.hospB.id).expect(404);
    });
  });

  it('platform status shows FHIR export, the archive, and ABDM as not connected', async () => {
    const admin = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true });
    const { login } = await import('./helpers/factory');
    const t = (await login(ctx, admin)).accessToken;
    const s = (await ctx.http().get(`${API}/platform/interop`).set({ Authorization: `Bearer ${t}` }).expect(200)).body;
    expect(s).toMatchObject({ fhirExport: { available: true, version: 'R4' }, imaging: { connected: true }, abdm: { connected: false } });
    await ctx.http().get(`${API}/platform/interop`).set(c.doc.auth()).expect(403);
  });
});
