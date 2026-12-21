import { createHash, generateKeyPairSync } from 'node:crypto';
import { decryptWithSecret, encodePoint, generateSenderKeys, parsePublicKey, sharedSecret } from '../src/abdm/fidelius';
import { API, createTestApp, type TestContext } from './helpers/app';
import { FakeAbdm } from './helpers/fake-abdm';
import { createUser, uniq } from './helpers/factory';
import { actor, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

// Gateway messages are loose JSON; the tests read fields directly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

type Bundle = { resourceType: string; type: string; entry: Array<{ fullUrl: string; resource: Json }> };

describe('ABDM as a Health Information Provider (e2e, stand-in gateway and HIU)', () => {
  const gw = new FakeAbdm();
  let ctx: TestContext;
  let c: Clinic;
  let admin: Actor;
  let nurse: Actor;
  let p: Awaited<ReturnType<typeof portalPatient>>;
  let person: { fullName: string; phone: string; globalPatientId: string; yob: number };
  let visitNumber: string;
  let withheldNumber: string;
  const HIP_A = `HIP-A-${uniq()}`;
  const HIP_B = `HIP-B-${uniq()}`;
  const ABHA = `pt.${uniq().toLowerCase()}@sbx`;
  const KEYS = ['ABDM_GATEWAY_URL', 'ABDM_CLIENT_ID', 'ABDM_CLIENT_SECRET', 'ABDM_GATEWAY_JWKS_URL', 'ABDM_OTP_SMS_TEMPLATE_ID', 'ABDM_ALLOW_INSECURE_PUSH', 'SMS_PROVIDER', 'MSG91_AUTH_KEY', 'MSG91_API_URL'];
  const saved: Record<string, string | undefined> = {};
  let n = 0;

  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const post = (path: string, who: Actor, body?: object, hid?: string) => ctx.http().post(`${H(hid)}${path}`).set(who.auth()).send(body ?? {});
  const notes = (con: string) => ctx.http().patch(`${H()}/consultations/${con}`).set(c.doc.auth()).send({ chiefComplaint: 'Review', assessment: 'Stable' }).expect(200);
  /** A call from the gateway into Lumio. */
  const inbound = (path: string, body: object, o: { hip?: string; token?: string; requestId?: string } = {}) => {
    const requestId = o.requestId ?? `gw-req-${++n}-${uniq()}`;
    return {
      requestId,
      res: ctx.http().post(`${API}/abdm/api/v3${path}`).set({ Authorization: `Bearer ${o.token ?? gw.sign()}`, 'REQUEST-ID': requestId, TIMESTAMP: new Date().toISOString(), 'X-CM-ID': 'sbx', ...(o.hip !== '' ? { 'X-HIP-ID': o.hip ?? HIP_A } : {}) }).send(body),
    };
  };
  const answered = (path: string, requestId: string) => gw.next(path, (x) => x.body.response?.requestId === requestId);
  const days = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

  beforeAll(async () => {
    const base = await gw.start();
    for (const k of KEYS) saved[k] = process.env[k];
    Object.assign(process.env, {
      ABDM_GATEWAY_URL: `${base}/gw`, ABDM_CLIENT_ID: 'lumio-test-client', ABDM_CLIENT_SECRET: 'lumio-test-secret', ABDM_GATEWAY_JWKS_URL: `${base}/certs`,
      ABDM_OTP_SMS_TEMPLATE_ID: 'dlt-abdm-otp-1', ABDM_ALLOW_INSECURE_PUSH: 'true', SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'msg91-test-key', MSG91_API_URL: `${base}/msg91`,
    });
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    admin = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
    nurse = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['NURSE'] }] }));
    p = await portalPatient(ctx);

    // A finished visit with released notes and a finalized prescription, and one the doctor withheld.
    const visit = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    await post(`/patients/${p.patientId}/vitals`, nurse, { visitId: visit, temperatureC: 37.2, pulseBpm: 88, systolicMmHg: 142, diastolicMmHg: 92 }).expect(201);
    const con = (await post(`/visits/${visit}/consultation`, c.doc).expect(201)).body.id;
    await post(`/consultations/${con}/diagnoses`, c.doc, { description: 'Essential hypertension', icdCode: 'I10', type: 'FINAL', isPrimary: true }).expect(201);
    const rx = (await post(`/consultations/${con}/prescriptions`, c.doc, { items: [{ medicineName: 'Amlodipine', strength: '5 mg', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: 'Once a day', durationDays: 30, quantity: 30, timing: 'AFTER_FOOD' }] }).expect(201)).body.id;
    await post(`/prescriptions/${rx}/finalize`, c.doc).expect(201);
    await notes(con);
    await post(`/consultations/${con}/finalize`, c.doc).expect(201);
    const withheld = (await post('/appointments', c.reception, { patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const con2 = (await post(`/visits/${withheld}/consultation`, c.doc).expect(201)).body.id;
    await post(`/consultations/${con2}/diagnoses`, c.doc, { description: 'Withheld condition', type: 'PROVISIONAL' }).expect(201);
    await notes(con2);
    await post(`/consultations/${con2}/finalize`, c.doc, { releasedToPatient: false }).expect(201);

    const row = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p.patientId }, include: { contacts: { where: { type: 'PHONE' } } } });
    person = { fullName: row.fullName, phone: row.contacts[0]!.normalizedValue, globalPatientId: row.globalPatientId, yob: row.dateOfBirth.getUTCFullYear() };
    visitNumber = (await ctx.prisma.visit.findUniqueOrThrow({ where: { id: visit } })).visitNumber;
    withheldNumber = (await ctx.prisma.visit.findUniqueOrThrow({ where: { id: withheld } })).visitNumber;
  });
  afterAll(async () => {
    await ctx.close();
    await gw.stop();
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  describe('setup', () => {
    it('platform admins set each hospital\'s HIP id; one id per hospital', async () => {
      await ctx.http().put(`${API}/platform/hospitals/${c.hospA.id}/abdm`).set(admin.auth()).send({ hipId: HIP_A }).expect(200);
      await ctx.http().put(`${API}/platform/hospitals/${c.hospB.id}/abdm`).set(admin.auth()).send({ hipId: HIP_B }).expect(200);
      expect((await ctx.http().put(`${API}/platform/hospitals/${c.hospB.id}/abdm`).set(admin.auth()).send({ hipId: HIP_A }).expect(409)).body.error.code).toBe('ABDM_HIP_IN_USE');
      await ctx.http().put(`${API}/platform/hospitals/${c.hospA.id}/abdm`).set(c.reception.auth()).send({ hipId: 'X' }).expect(403);
      expect((await ctx.http().get(`${API}/platform/abdm`).set(admin.auth()).expect(200)).body).toMatchObject({ connected: true, role: 'HIP', linkOtpSms: true });
      expect((await ctx.http().get(`${API}/platform/interop`).set(admin.auth()).expect(200)).body.abdm).toMatchObject({ connected: true });
      expect(await ctx.prisma.auditLog.count({ where: { action: 'hospital.abdm_hip_set', entityId: c.hospA.id } })).toBe(1);
    });
  });

  describe('gateway calls are verified', () => {
    const body = () => ({ transactionId: 'tx-auth', patient: { id: 'x@sbx', name: 'X', gender: 'M', yearOfBirth: 1990, verifiedIdentifiers: [] } });
    it('refuses calls without a valid gateway token, and stores nothing', async () => {
      const before = await ctx.prisma.abdmInboundMessage.count();
      await ctx.http().post(`${API}/abdm/api/v3/hip/patient/care-context/discover`).set({ 'REQUEST-ID': 'r-none' }).send(body()).expect(401);
      const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      await inbound('/hip/patient/care-context/discover', body(), { token: gw.sign({}, other) }).res.expect(401);
      await inbound('/hip/patient/care-context/discover', body(), { token: gw.sign({ exp: Math.floor(Date.now() / 1000) - 3600 }) }).res.expect(401);
      const t = gw.sign().split('.');
      await inbound('/hip/patient/care-context/discover', body(), { token: `${t[0]}.${Buffer.from(JSON.stringify({ exp: 9e9 })).toString('base64url')}.${t[2]}` }).res.expect(401);
      expect(await ctx.prisma.abdmInboundMessage.count()).toBe(before);
    });
    it('needs a REQUEST-ID, and stores a repeated delivery once', async () => {
      await ctx.http().post(`${API}/abdm/api/v3/hip/patient/care-context/discover`).set({ Authorization: `Bearer ${gw.sign()}` }).send(body()).expect(400);
      const first = inbound('/hip/patient/care-context/discover', body(), { requestId: 'dup-1' });
      await first.res.expect(202);
      await inbound('/hip/patient/care-context/discover', body(), { requestId: 'dup-1' }).res.expect(202);
      await answered('/user-initiated-linking/v3/patient/care-context/on-discover', 'dup-1');
      await new Promise((r) => setTimeout(r, 200));
      expect(gw.calls.filter((x) => x.body.response?.requestId === 'dup-1')).toHaveLength(1);
    });
  });

  describe('patient-initiated linking', () => {
    const discover = (patient: object, hip?: string) => inbound('/hip/patient/care-context/discover', { transactionId: `tx-${uniq()}`, patient }, { hip });

    it('does not match on a name alone, or a mobile with a different name', async () => {
      const a = discover({ id: 'someone@sbx', name: person.fullName, gender: 'M', yearOfBirth: person.yob, verifiedIdentifiers: [] });
      await a.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/patient/care-context/on-discover', a.requestId)).body.error.code).toBe('ABDM-1010');
      const b = discover({ id: 'someone@sbx', name: 'Somebody Else', gender: 'U', yearOfBirth: person.yob, verifiedIdentifiers: [{ type: 'MOBILE', value: person.phone.slice(-10) }] });
      await b.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/patient/care-context/on-discover', b.requestId)).body.error.code).toBe('ABDM-1010');
    });

    it('finds the patient by verified mobile, name and year of birth, and offers only released records', async () => {
      const d = discover({ id: ABHA, name: person.fullName.toUpperCase(), gender: 'U', yearOfBirth: person.yob, verifiedIdentifiers: [{ type: 'MOBILE', value: person.phone.slice(-10) }] });
      await d.res.expect(202);
      const call = await answered('/user-initiated-linking/v3/patient/care-context/on-discover', d.requestId);
      expect(call.headers['x-hip-id']).toBe(HIP_A);
      expect(call.headers['x-cm-id']).toBe('sbx');
      expect(call.headers['request-id']).toBeTruthy();
      expect(call.body.matchedBy).toEqual(['MOBILE']);
      const groups = call.body.patient as Array<{ referenceNumber: string; hiType: string; careContexts: Array<{ referenceNumber: string }> }>;
      expect(groups.map((g) => g.hiType).sort()).toEqual(['OPConsultation', 'Prescription']);
      for (const g of groups) {
        expect(g.referenceNumber).toBe(person.globalPatientId);
        expect(g.careContexts.map((x) => x.referenceNumber)).toEqual([visitNumber]);
      }
      expect(JSON.stringify(call.body)).not.toContain(withheldNumber);
    });

    it("hospital B's HIP finds no records of hospital A", async () => {
      const d = discover({ id: ABHA, name: person.fullName, gender: 'U', yearOfBirth: person.yob, verifiedIdentifiers: [{ type: 'MOBILE', value: person.phone.slice(-10) }] }, HIP_B);
      await d.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/patient/care-context/on-discover', d.requestId)).body.error.code).toBe('ABDM-1011');
    });

    let linkRef: string;
    it('sends a one-time code to the phone on file', async () => {
      const i = inbound('/hip/link/care-context/init', { transactionId: 'tx-link-1', abhaAddress: ABHA, patient: [{ referenceNumber: person.globalPatientId, careContexts: [{ referenceNumber: visitNumber }], hiType: 'OPConsultation', count: 1 }] });
      await i.res.expect(202);
      const call = await answered('/user-initiated-linking/v3/link/care-context/on-init', i.requestId);
      expect(call.body).toMatchObject({ transactionId: 'tx-link-1', link: { authenticationType: 'DIRECT', meta: { communicationMedium: 'MOBILE' } } });
      expect(call.body.link.meta.communicationHint).not.toContain(person.phone.slice(-10, -4));
      linkRef = call.body.link.referenceNumber;
      const sms = gw.sms.at(-1)!;
      expect(sms).toMatchObject({ mobile: person.phone.replace('+', ''), template: 'dlt-abdm-otp-1' });
      expect(sms.otp).toMatch(/^\d{6}$/);
      const row = await ctx.prisma.abdmLinkRequest.findUniqueOrThrow({ where: { linkRefNumber: linkRef } });
      expect(row.otpHash).not.toContain(sms.otp);
    });

    it('refuses records that are not available (the withheld visit)', async () => {
      const i = inbound('/hip/link/care-context/init', { transactionId: 'tx-link-x', abhaAddress: ABHA, patient: [{ referenceNumber: person.globalPatientId, careContexts: [{ referenceNumber: withheldNumber }] }] });
      await i.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/link/care-context/on-init', i.requestId)).body.error.code).toBe('ABDM-1013');
    });

    it('a wrong code is refused and counted; the right one links the visit and verifies the ABHA', async () => {
      const wrong = inbound('/hip/link/care-context/confirm', { confirmation: { linkRefNumber: linkRef, token: gw.sms.at(-1)!.otp === '000000' ? '111111' : '000000' } });
      await wrong.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/link/care-context/on-confirm', wrong.requestId)).body.error.code).toBe('ABDM-1018');
      expect((await ctx.prisma.abdmLinkRequest.findUniqueOrThrow({ where: { linkRefNumber: linkRef } })).attempts).toBe(1);

      const ok = inbound('/hip/link/care-context/confirm', { confirmation: { linkRefNumber: linkRef, token: gw.sms.at(-1)!.otp } });
      await ok.res.expect(202);
      const call = await answered('/user-initiated-linking/v3/link/care-context/on-confirm', ok.requestId);
      expect(call.body.error).toBeUndefined();
      expect(call.body.patient.flatMap((g: { careContexts: Array<{ referenceNumber: string }> }) => g.careContexts.map((x) => x.referenceNumber))).toContain(visitNumber);
      const cc = await ctx.prisma.abdmCareContext.findFirstOrThrow({ where: { referenceNumber: visitNumber } });
      expect(cc).toMatchObject({ state: 'LINKED', linkedVia: 'PATIENT_OTP', abhaAddress: ABHA, hospitalId: c.hospA.id });
      expect(cc.hiTypes.sort()).toEqual(['OPConsultation', 'Prescription']);
      expect(await ctx.prisma.patientIdentifier.findFirst({ where: { patientId: p.patientId, type: 'ABHA_ADDRESS' } })).toMatchObject({ value: ABHA, verifiedAt: expect.any(Date) });
      expect(await ctx.prisma.auditLog.count({ where: { action: 'abdm.care_contexts.linked', entityId: p.patientId } })).toBe(1);

      // The code cannot be used again.
      const again = inbound('/hip/link/care-context/confirm', { confirmation: { linkRefNumber: linkRef, token: gw.sms.at(-1)!.otp } });
      await again.res.expect(202);
      expect((await answered('/user-initiated-linking/v3/link/care-context/on-confirm', again.requestId)).body.error.code).toBe('ABDM-1016');
    });

    it('stops after five wrong codes', async () => {
      // A fresh link request for the same visit is refused (already linked), so use the guard directly on a new row.
      const req = await ctx.prisma.abdmLinkRequest.create({ data: { hospitalId: c.hospA.id, patientId: p.patientId, transactionId: 'tx-brute', linkRefNumber: `brute-${uniq()}`, abhaAddress: ABHA, careContexts: [visitNumber], otpHash: 'x', expiresAt: new Date(Date.now() + 600_000) } });
      for (let i = 0; i < 6; i++) {
        const w = inbound('/hip/link/care-context/confirm', { confirmation: { linkRefNumber: req.linkRefNumber, token: '123456' } });
        await w.res.expect(202);
        await answered('/user-initiated-linking/v3/link/care-context/on-confirm', w.requestId);
      }
      const after = await ctx.prisma.abdmLinkRequest.findUniqueOrThrow({ where: { id: req.id } });
      expect(after).toMatchObject({ status: 'FAILED', attempts: 5 });
    });

    it('once linked, discovery by ABHA address finds nothing new to link', async () => {
      const d = discover({ id: ABHA, name: 'Any Name', verifiedIdentifiers: [] });
      await d.res.expect(202);
      const call = await answered('/user-initiated-linking/v3/patient/care-context/on-discover', d.requestId);
      expect(call.body.error.code).toBe('ABDM-1011');
    });
  });

  describe('consent and health-information transfer', () => {
    const CONSENT = `consent-${uniq()}`;
    const hiu = generateSenderKeys();
    const hiuKey = () => ({ cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: days(1), parameters: 'Curve25519/32byte random key', keyValue: encodePoint(parsePublicKey(hiu.publicKeyX509)).toString('base64') }, nonce: hiu.nonce });
    const notify = (status: string, detail: Json | undefined, consentId = CONSENT, hip = HIP_A) =>
      inbound('/consent/request/hip/notify', { notification: { status, consentId, ...(detail ? { consentDetail: detail } : {}), signature: 'sig' } }, { hip });
    const detail = (over: Json = {}) => ({
      consentId: CONSENT, createdAt: new Date().toISOString(), patient: { id: ABHA },
      careContexts: [{ patientReference: person.globalPatientId, careContextReference: visitNumber }],
      purpose: { code: 'CAREMGT' }, hip: { id: HIP_A }, hiu: { id: 'HIU-TEST-1' }, hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
      permission: { accessMode: 'VIEW', dateRange: { from: days(-30), to: days(1) }, dataEraseAt: days(30), frequency: { unit: 'HOUR', value: 1, repeats: 0 } },
      ...over,
    });
    const hiRequest = (over: Json = {}, consentId = CONSENT, hip = HIP_A) =>
      inbound('/hip/health-information/request', { transactionId: `hi-tx-${uniq()}`, hiRequest: { consent: { id: consentId }, dateRange: { from: days(-10), to: days(0.5) }, dataPushUrl: `${gw.base}/hiu/push`, keyMaterial: hiuKey(), ...over } }, { hip });

    it('accepts a consent for a linked visit and acknowledges it', async () => {
      const r = notify('GRANTED', detail());
      await r.res.expect(202);
      const call = await answered('/consent/v3/request/hip/on-notify', r.requestId);
      expect(call.body.acknowledgement).toEqual([{ status: 'OK', consentId: CONSENT }]);
      expect(await ctx.prisma.abdmConsent.findUniqueOrThrow({ where: { consentId: CONSENT } })).toMatchObject({ status: 'GRANTED', hospitalId: c.hospA.id, careContexts: [visitNumber], hiuId: 'HIU-TEST-1', accessMode: 'VIEW' });
    });

    it('refuses consents for records not linked here, or for another ABHA', async () => {
      const a = notify('GRANTED', detail({ careContexts: [{ patientReference: person.globalPatientId, careContextReference: withheldNumber }] }), `c-${uniq()}`);
      await a.res.expect(202);
      expect((await answered('/consent/v3/request/hip/on-notify', a.requestId)).body.acknowledgement[0].status).toBe('ERRORED');
      const b = notify('GRANTED', detail({ patient: { id: 'intruder@sbx' } }), `c-${uniq()}`);
      await b.res.expect(202);
      expect((await answered('/consent/v3/request/hip/on-notify', b.requestId)).body.acknowledgement[0].status).toBe('ERRORED');
    });

    it('sends the consented records, encrypted for the HIU, then reports the transfer', async () => {
      const r = hiRequest();
      await r.res.expect(202);
      const ack = await answered('/data-flow/v3/health-information/hip/on-request', r.requestId);
      expect(ack.body.hiRequest.sessionStatus).toBe('ACKNOWLEDGED');
      const push = await gw.waitPush(1);
      expect(push).toMatchObject({ pageNumber: 0, pageCount: 1, transactionId: ack.body.hiRequest.transactionId, keyMaterial: { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { parameters: 'Curve25519/32byte random key' } } });
      expect(push.entries).toHaveLength(2);
      const secret = sharedSecret(hiu.privateKey, parsePublicKey(push.keyMaterial.dhPublicKey.keyValue));
      const docs = push.entries.map((e: { content: string; checksum: string; careContextReference: string; media: string }) => {
        expect(e).toMatchObject({ careContextReference: visitNumber, media: 'application/fhir+json' });
        const plain = decryptWithSecret(e.content, secret, push.keyMaterial.nonce, hiu.nonce);
        expect(createHash('md5').update(plain).digest('hex')).toBe(e.checksum);
        return JSON.parse(plain) as Bundle;
      });
      const byType = Object.fromEntries(docs.map((d: Bundle) => [d.entry[0]!.resource.type.coding[0].code, d]));
      expect(Object.keys(byType).sort()).toEqual(['371530004', '440545006']);
      for (const d of docs as Bundle[]) {
        expect(d).toMatchObject({ resourceType: 'Bundle', type: 'document' });
        expect(d.entry[0]!.resource).toMatchObject({ resourceType: 'Composition', status: 'final' });
        const urls = new Set(d.entry.map((e) => e.fullUrl));
        for (const s of d.entry[0]!.resource.section) for (const x of s.entry) expect(urls.has(x.reference)).toBe(true);
      }
      expect(JSON.stringify(byType['371530004'])).toContain('Essential hypertension');
      expect(JSON.stringify(byType['440545006'])).toContain('Amlodipine');
      expect(JSON.stringify(docs)).not.toContain('Withheld condition');

      const done = await gw.next('/data-flow/v3/health-information/notify', (x) => x.body.notification?.transactionId === ack.body.hiRequest.transactionId);
      expect(done.body.notification).toMatchObject({ consentId: CONSENT, notifier: { type: 'HIP', id: HIP_A }, statusNotification: { sessionStatus: 'TRANSFERRED', hipId: HIP_A, statusResponses: [{ careContextReference: visitNumber, hiStatus: 'DELIVERED' }] } });
      expect(await ctx.prisma.abdmTransfer.findUniqueOrThrow({ where: { transactionId: ack.body.hiRequest.transactionId } })).toMatchObject({ status: 'TRANSFERRED', entries: 2 });
      expect(await ctx.prisma.auditLog.findFirst({ where: { action: 'abdm.health_information.shared', entityId: CONSENT } })).toMatchObject({ hospitalId: c.hospA.id });
    });

    it('reports a failed push to the gateway', async () => {
      gw.pushStatus = 500;
      const r = hiRequest();
      await r.res.expect(202);
      const tx = (await answered('/data-flow/v3/health-information/hip/on-request', r.requestId)).body.hiRequest.transactionId;
      const done = await gw.next('/data-flow/v3/health-information/notify', (x) => x.body.notification?.transactionId === tx);
      expect(done.body.notification.statusNotification).toMatchObject({ sessionStatus: 'FAILED', statusResponses: [{ hiStatus: 'ERRORED' }] });
      expect((await ctx.prisma.abdmTransfer.findUniqueOrThrow({ where: { transactionId: tx } })).status).toBe('FAILED');
      gw.pushStatus = 202;
    });

    it('refuses requests outside the consent, with bad keys, or from another hospital\'s HIP', async () => {
      const cases = [
        hiRequest({ dateRange: { from: days(-60), to: days(1) } }),
        hiRequest({ keyMaterial: { ...hiuKey(), curve: 'P-256' } }),
        hiRequest({ keyMaterial: { ...hiuKey(), dhPublicKey: { ...hiuKey().dhPublicKey, keyValue: Buffer.alloc(65, 4).toString('base64') } } }),
        hiRequest({ keyMaterial: { ...hiuKey(), dhPublicKey: { ...hiuKey().dhPublicKey, expiry: days(-1) } } }),
        hiRequest({}, `missing-${uniq()}`),
        hiRequest({}, CONSENT, HIP_B),
      ];
      const pushes = gw.pushes.length;
      for (const r of cases) {
        await r.res.expect(202);
        const a = await answered('/data-flow/v3/health-information/hip/on-request', r.requestId);
        expect(a.body.hiRequest.sessionStatus).toBe('ERRORED');
        expect(a.body.error.code).toBe('ABDM-1020');
      }
      expect(gw.pushes.length).toBe(pushes);
    });

    it('a revoked consent stops further transfers', async () => {
      const r = notify('REVOKED', undefined);
      await r.res.expect(202);
      await answered('/consent/v3/request/hip/on-notify', r.requestId);
      expect((await ctx.prisma.abdmConsent.findUniqueOrThrow({ where: { consentId: CONSENT } })).status).toBe('REVOKED');
      const q = hiRequest();
      await q.res.expect(202);
      expect((await answered('/data-flow/v3/health-information/hip/on-request', q.requestId)).body.error.message).toMatch(/revoked/);
    });
  });

  describe('staff linking (HIP-initiated)', () => {
    let q: Awaited<ReturnType<typeof portalPatient>>;
    let visitId: string;
    const ABHA2 = `second.${uniq().toLowerCase()}@sbx`;

    beforeAll(async () => {
      q = await portalPatient(ctx);
      visitId = (await post('/appointments', c.reception, { patientId: q.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
      const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body.id;
      await post(`/consultations/${con}/diagnoses`, c.doc, { description: 'Migraine', type: 'FINAL', isPrimary: true }).expect(201);
      await notes(con);
      await post(`/consultations/${con}/finalize`, c.doc).expect(201);
    });

    it('needs the ABHA address recorded first', async () => {
      expect((await post(`/abdm/visits/${visitId}/link`, c.reception).expect(409)).body.error.code).toBe('ABDM_NO_ABHA');
    });

    it('records an ABHA (masked in summaries), and refuses one held by another patient', async () => {
      await ctx.http().put(`${H()}/patients/${q.patientId}/abha`).set(c.reception.auth()).send({ abhaAddress: ABHA2.toUpperCase(), abhaNumber: '91-1234-5678-9012' }).expect(200);
      const s = (await ctx.http().get(`${H()}/patients/${q.patientId}/abdm`).set(c.reception.auth()).expect(200)).body;
      expect(s.abha).toEqual(expect.arrayContaining([{ type: 'ABHA_ADDRESS', value: ABHA2, verified: false }, { type: 'ABHA_NUMBER', value: 'XX-XXXX-XXXX-9012', verified: false }]));
      expect((await ctx.http().put(`${H()}/patients/${q.patientId}/abha`).set(c.reception.auth()).send({ abhaAddress: ABHA }).expect(409)).body.error.code).toBe('ABDM_ABHA_IN_USE');
      await ctx.http().put(`${H()}/patients/${q.patientId}/abha`).set(c.reception.auth()).send({ abhaAddress: 'not an abha' }).expect(400);
      await ctx.http().get(`${H(c.hospB.id)}/patients/${q.patientId}/abdm`).set(c.reception.auth()).expect(403);
    });

    it('asks ABDM for a link token, then links the visit with it, and reuses the token next time', async () => {
      expect((await post(`/abdm/visits/${visitId}/link`, c.reception).expect(201)).body).toEqual({ visitId, state: 'PENDING' });
      const gen = await gw.next('/v3/token/generate-token', (x) => x.body.abhaAddress === ABHA2);
      expect(gen.headers['x-hip-id']).toBe(HIP_A);
      expect(gen.body).toMatchObject({ abhaAddress: ABHA2, yearOfBirth: 1992 });

      const exp = Math.floor(Date.now() / 1000) + 3600;
      const linkToken = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ abhaNumber: '91-1234-5678-9012', exp })).toString('base64url')}.sig`;
      await inbound('/hip/token/on-generate-token', { abhaAddress: ABHA2, linkToken, response: { requestId: gen.headers['request-id'] } }).res.expect(202);
      const add = await gw.next('/hip/v3/link/carecontext', (x) => x.body.abhaAddress === ABHA2);
      expect(add.headers['x-link-token']).toBe(linkToken);
      expect(add.body).toMatchObject({ abhaNumber: '91-1234-5678-9012', patient: [{ hiType: 'OPConsultation', careContexts: [{ referenceNumber: expect.any(String) }] }] });
      const stored = await ctx.prisma.abdmLinkToken.findFirstOrThrow({ where: { abhaAddress: ABHA2 } });
      expect(stored.token).not.toContain(linkToken.split('.')[1]);

      await inbound('/link/on_carecontext', { abhaAddress: ABHA2, status: 'Successfully Linked care context', response: { requestId: add.headers['request-id'] } }).res.expect(202);
      for (let i = 0; i < 100 && (await ctx.prisma.abdmCareContext.findUniqueOrThrow({ where: { visitId } })).state !== 'LINKED'; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await ctx.prisma.abdmCareContext.findUniqueOrThrow({ where: { visitId } })).toMatchObject({ state: 'LINKED', linkedVia: 'HIP_INITIATED' });
      expect((await post(`/abdm/visits/${visitId}/link`, c.reception).expect(409)).body.error.code).toBe('ABDM_ALREADY_LINKED');

      // A second visit uses the stored token: no new token request.
      const v2 = (await post('/appointments', c.reception, { patientId: q.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
      const con = (await post(`/visits/${v2}/consultation`, c.doc).expect(201)).body.id;
      await post(`/consultations/${con}/diagnoses`, c.doc, { description: 'Follow-up', type: 'FINAL', isPrimary: true }).expect(201);
      await notes(con);
      await post(`/consultations/${con}/finalize`, c.doc).expect(201);
      const tokens = gw.calls.filter((x) => x.path === '/v3/token/generate-token').length;
      await post(`/abdm/visits/${v2}/link`, c.reception).expect(201);
      await gw.next('/hip/v3/link/carecontext', (x) => x.body.abhaAddress === ABHA2 && x !== add);
      expect(gw.calls.filter((x) => x.path === '/v3/token/generate-token').length).toBe(tokens);
    });

    it('nurses cannot link records', async () => {
      await post(`/abdm/visits/${visitId}/link`, nurse).expect(403);
    });
  });

  describe('resilience', () => {
    it('retries an answer the gateway could not take, from the inbox', async () => {
      gw.failNext['/user-initiated-linking/v3/patient/care-context/on-discover'] = 3; // the session call itself retries once on 401 only
      const d = inbound('/hip/patient/care-context/discover', { transactionId: 'tx-retry', patient: { id: 'nobody@sbx', verifiedIdentifiers: [] } });
      await d.res.expect(202);
      for (let i = 0; i < 100; i++) {
        const row = await ctx.prisma.abdmInboundMessage.findUnique({ where: { requestId: d.requestId } });
        if (row && row.attempts > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(await ctx.prisma.abdmInboundMessage.findUniqueOrThrow({ where: { requestId: d.requestId } })).toMatchObject({ status: 'PENDING', attempts: 1 });
      // The periodic job picks it up again (attempt backoff is 30 s per attempt; age it instead of waiting).
      for (let k = 0; k < 3; k++) {
        await ctx.prisma.abdmInboundMessage.update({ where: { requestId: d.requestId }, data: { receivedAt: new Date(Date.now() - 10 * 60_000) } });
        await ctx.app.get((await import('../src/abdm/abdm.service')).AbdmService).processDue();
      }
      await answered('/user-initiated-linking/v3/patient/care-context/on-discover', d.requestId);
      expect(await ctx.prisma.abdmInboundMessage.findUniqueOrThrow({ where: { requestId: d.requestId } })).toMatchObject({ status: 'DONE', body: {} });
    });
  });
});
