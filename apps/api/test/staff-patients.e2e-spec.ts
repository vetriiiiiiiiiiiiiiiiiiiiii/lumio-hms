import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, nextPhone, openSlots, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/** Reception patient registration, duplicate detection, search, profile, edit and two-person merge. */
describe('Staff patient management (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let adminB: Actor;
  const url = (p = '') => `${API}/hospitals/${c.hospA.id}${p}`;
  const reg = (over: Record<string, unknown> = {}, auth = c.reception.auth()) =>
    ctx.http().post(url('/patients')).set(auth).send({ fullName: 'Lakshmi Narayanan', dateOfBirth: '1975-08-15', phone: nextPhone(), gender: 'FEMALE', consentConfirmed: true, ...over });

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    adminB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
  });
  afterAll(() => ctx.close());

  describe('registration', () => {
    let created: { id: string; globalPatientId: string };

    it('registers a patient at the desk with a global patient ID', async () => {
      const res = await reg({ fullName: 'Selvi Murugan', dateOfBirth: '1988-02-02', email: 'selvi@lumio.test', emergencyContactName: 'Murugan', emergencyContactPhone: nextPhone(), emergencyContactRelationship: 'Husband' }).expect(201);
      created = res.body.patient;
      expect(created.globalPatientId).toMatch(/^LUM-P-\d{6,}$/);
      expect(res.body.patient).toMatchObject({ fullName: 'Selvi Murugan', dateOfBirth: '1988-02-02', status: 'ACTIVE', email: 'selvi@lumio.test' });
    });

    it('stores contacts, consent and the registering hospital', async () => {
      const p = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: created.id }, include: { contacts: true, consents: true } });
      expect(p.registeredAtHospitalId).toBe(c.hospA.id);
      expect(p.registrationSource).toBe('RECEPTION');
      expect(p.contacts.map((x) => x.type).sort()).toEqual(['EMAIL', 'EMERGENCY_CONTACT', 'PHONE']);
      expect(p.consents).toHaveLength(1);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.registered', entityId: created.id } })).toBe(1);
    });

    it('phone registrations are recorded as PHONE', async () => {
      const res = await reg({ fullName: 'Phone Caller', dateOfBirth: '1960-06-06', source: 'PHONE' }).expect(201);
      expect((await ctx.prisma.patient.findUniqueOrThrow({ where: { id: res.body.patient.id } })).registrationSource).toBe('PHONE');
    });

    it('warns about a likely duplicate and returns the candidates', async () => {
      const res = await reg({ fullName: 'Selvi Murugan', dateOfBirth: '1988-02-02' }).expect(409);
      expect(res.body.error.code).toBe('POSSIBLE_DUPLICATE');
      expect(res.body.error.details.candidates[0].patient.id).toBe(created.id);
      expect(res.body.error.details.candidates[0].reasons).toContain('SAME_NAME_AND_DOB');
    });

    it('flags a similar spelling with the same date of birth', async () => {
      const res = await reg({ fullName: 'Selvi Murukan', dateOfBirth: '1988-02-02' }).expect(409);
      expect(res.body.error.details.candidates[0].reasons).toContain('SIMILAR_NAME_AND_DOB');
    });

    it('flags the same email', async () => {
      const res = await reg({ fullName: 'Different Name', dateOfBirth: '2001-01-01', email: 'selvi@lumio.test' }).expect(409);
      expect(res.body.error.details.candidates[0].reasons).toContain('SAME_EMAIL');
    });

    it('creates the record anyway once staff confirm it is a different person (never auto-merges)', async () => {
      const res = await reg({ fullName: 'Selvi Murugan', dateOfBirth: '1988-02-02', acknowledgePossibleDuplicates: true }).expect(201);
      expect(res.body.patient.id).not.toBe(created.id);
      expect(res.body.possibleDuplicatesAcknowledged).toBeGreaterThan(0);
      expect((await ctx.prisma.patient.findUniqueOrThrow({ where: { id: created.id } })).status).toBe('ACTIVE');
    });

    it('a family member sharing a phone is not flagged', async () => {
      const phone = nextPhone();
      await reg({ fullName: 'Ravi Kumar', dateOfBirth: '1970-01-01', phone }).expect(201);
      await reg({ fullName: 'Divya Kumar', dateOfBirth: '2005-05-05', phone }).expect(201);
    });

    it('the duplicate-check endpoint previews matches without creating anything', async () => {
      const before = await ctx.prisma.patient.count({ where: { fullName: 'Selvi Murugan' } });
      const res = await ctx.http().post(url('/patients/duplicate-check')).set(c.reception.auth()).send({ fullName: 'Selvi Murugan', dateOfBirth: '1988-02-02' }).expect(201);
      expect(res.body.candidates.length).toBeGreaterThanOrEqual(2);
      expect(await ctx.prisma.patient.count({ where: { fullName: 'Selvi Murugan' } })).toBe(before);
    });

    it.each([
      [{ fullName: '' }, 'empty name'],
      [{ dateOfBirth: '15-08-1975' }, 'bad date'],
      [{ dateOfBirth: '2999-01-01' }, 'future date'],
      [{ phone: 'abc' }, 'bad phone'],
      [{ email: 'not-an-email' }, 'bad email'],
      [{ gender: 'X' }, 'bad gender'],
      [{ consentConfirmed: false }, 'no consent'],
      [{ source: 'PORTAL' }, 'portal source not allowed at desk'],
      [{ emergencyContactPhone: '12' }, 'bad emergency phone'],
    ] as Array<[Record<string, unknown>, string]>)('rejects %j (%s)', async (over) => {
      await reg(over).expect(400);
    });

    it('a doctor cannot register patients', async () => {
      await reg({}, c.doc.auth()).expect(403);
    });
  });

  describe('search', () => {
    let p: { id: string; globalPatientId: string; phone: string };

    beforeAll(async () => {
      const phone = nextPhone();
      const res = await reg({ fullName: 'Karthik Subramanian', dateOfBirth: '1983-03-03', phone, email: 'karthik@lumio.test' }).expect(201);
      p = { ...res.body.patient, phone };
    });

    it.each([
      ['global patient ID', () => p.globalPatientId],
      ['lower-case patient ID', () => p.globalPatientId.toLowerCase()],
      ['phone with spaces', () => p.phone],
      ['phone digits only', () => p.phone.replace(/\D/g, '').slice(2)],
      ['email', () => 'KARTHIK@lumio.test'],
      ['full name', () => 'Karthik Subramanian'],
      ['partial name', () => 'subram'],
      ['names in any order', () => 'Subramanian Karthik'],
    ])('finds the patient by %s', async (_label, q) => {
      const res = await ctx.http().get(url('/patients')).query({ q: q() }).set(c.reception.auth()).expect(200);
      expect(res.body.items.map((x: { id: string }) => x.id)).toContain(p.id);
    });

    it('narrows by date of birth', async () => {
      const hit = await ctx.http().get(url('/patients')).query({ q: 'Karthik', dateOfBirth: '1983-03-03' }).set(c.reception.auth()).expect(200);
      expect(hit.body.items.map((x: { id: string }) => x.id)).toContain(p.id);
      const miss = await ctx.http().get(url('/patients')).query({ q: 'Karthik', dateOfBirth: '1999-09-09' }).set(c.reception.auth()).expect(200);
      expect(miss.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);
    });

    it('masks phone and email in results', async () => {
      const res = await ctx.http().get(url('/patients')).query({ q: p.globalPatientId }).set(c.reception.auth()).expect(200);
      expect(res.body.items[0].phone).toMatch(/^•+\d{4}$/);
      expect(res.body.items[0].email).toBe('k•••@lumio.test');
    });

    it('audits searches without storing the search text', async () => {
      await ctx.http().get(url('/patients')).query({ q: p.phone }).set(c.reception.auth()).expect(200);
      const log = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'patient.searched', actorUserId: c.reception.user.id }, orderBy: { occurredAt: 'desc' } });
      expect(log.metadata).toMatchObject({ queryType: 'phone' });
      expect(JSON.stringify(log.metadata)).not.toContain(p.phone.replace(/\D/g, '').slice(-6));
    });

    it('patient identity is global: Hospital B can find a patient registered at A', async () => {
      const res = await ctx.http().get(`${API}/hospitals/${c.hospB.id}/patients`).query({ q: p.globalPatientId }).set(c.receptionB.auth()).expect(200);
      expect(res.body.items[0].id).toBe(p.id);
    });

    it.each([['a'], [''], ['x'.repeat(101)]])('rejects query %j', async (q) => {
      await ctx.http().get(url('/patients')).query({ q }).set(c.reception.auth()).expect(400);
    });

    it('lab staff cannot search patients', async () => {
      const lab = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['LAB_TECHNICIAN'] }] }));
      await ctx.http().get(url('/patients')).query({ q: 'Karthik' }).set(lab.auth()).expect(403);
    });

    it('paginates', async () => {
      const res = await ctx.http().get(url('/patients')).query({ q: 'Selvi', pageSize: 1 }).set(c.reception.auth()).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.total).toBeGreaterThanOrEqual(2);
    });
  });

  describe('profile and corrections', () => {
    let id: string;
    beforeAll(async () => {
      id = (await reg({ fullName: 'Fathima Begum', dateOfBirth: '1979-07-07', email: 'fathima@lumio.test' }).expect(201)).body.patient.id;
    });

    it('shows the full profile and audits the view', async () => {
      const res = await ctx.http().get(url(`/patients/${id}`)).set(c.reception.auth()).expect(200);
      expect(res.body).toMatchObject({ id, fullName: 'Fathima Begum', hasPortalAccount: false, registeredAt: { id: c.hospA.id } });
      expect(res.body.contacts.find((x: { type: string }) => x.type === 'EMAIL').value).toBe('fathima@lumio.test');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.viewed', entityId: id } })).toBeGreaterThan(0);
    });

    it('includes recent appointments at this hospital', async () => {
      const s = (await openSlots(ctx, c))[30]!;
      await ctx.http().post(url('/appointments')).set(c.reception.auth()).send({ patientId: id, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(201);
      const res = await ctx.http().get(url(`/patients/${id}`)).set(c.reception.auth()).expect(200);
      expect(res.body.recentAppointments).toHaveLength(1);
    });

    it('corrects demographics with a reason, recording which fields changed', async () => {
      const res = await ctx.http().patch(url(`/patients/${id}`)).set(c.reception.auth()).send({ fullName: 'Fathima Begum S', city: 'Madurai', reason: 'Spelling corrected from ID card' }).expect(200);
      expect(res.body.updated.sort()).toEqual(['city', 'fullName']);
      const log = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'patient.updated', entityId: id } });
      expect(log.metadata).toMatchObject({ fields: expect.arrayContaining(['city', 'fullName']) });
    });

    it('refuses an update with no real change', async () => {
      const res = await ctx.http().patch(url(`/patients/${id}`)).set(c.reception.auth()).send({ city: 'Madurai', reason: 'Nothing new' }).expect(400);
      expect(res.body.error.code).toBe('NO_CHANGES');
    });

    it('requires a reason', async () => {
      await ctx.http().patch(url(`/patients/${id}`)).set(c.reception.auth()).send({ city: 'Chennai' }).expect(400);
    });

    it('a doctor can view but not edit demographics', async () => {
      await ctx.http().get(url(`/patients/${id}`)).set(c.doc.auth()).expect(200);
      await ctx.http().patch(url(`/patients/${id}`)).set(c.doc.auth()).send({ city: 'Chennai', reason: 'Testing' }).expect(403);
    });

    it('unknown patient is 404', async () => {
      await ctx.http().get(url('/patients/00000000-0000-4000-8000-000000000000')).set(c.reception.auth()).expect(404);
    });

    it('a non-UUID id is 400', async () => {
      await ctx.http().get(url('/patients/not-a-uuid')).set(c.reception.auth()).expect(400);
    });
  });

  describe('two-person merge', () => {
    let survivor: string;
    let dup: string;
    let requestId: string;
    let dupAppointmentId: string;

    beforeAll(async () => {
      survivor = (await reg({ fullName: 'Arjun Mehta', dateOfBirth: '1995-09-09' }).expect(201)).body.patient.id;
      dup = (await reg({ fullName: 'Arjun Mehtha', dateOfBirth: '1995-09-09', acknowledgePossibleDuplicates: true }).expect(201)).body.patient.id;
      const s = (await openSlots(ctx, c))[35]!;
      dupAppointmentId = (await ctx.http().post(url('/appointments')).set(c.reception.auth()).send({ patientId: dup, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(201)).body.id;
    });

    it('reception requests a merge', async () => {
      const res = await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send({ survivingPatientId: survivor, mergedPatientId: dup, reason: 'Same person, registered twice with a typo' }).expect(201);
      requestId = res.body.id;
      expect(res.body.status).toBe('REQUESTED');
    });

    it('a second request for the same record is refused while one is open', async () => {
      const res = await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send({ survivingPatientId: survivor, mergedPatientId: dup, reason: 'Duplicate request again' }).expect(409);
      expect(res.body.error.code).toBe('MERGE_ALREADY_REQUESTED');
    });

    it('reception cannot approve (needs patient.merge)', async () => {
      await ctx.http().post(url(`/patient-merges/${requestId}/decision`)).set(c.reception.auth()).send({ decision: 'APPROVE' }).expect(403);
    });

    it('nothing changes before approval', async () => {
      expect((await ctx.prisma.patient.findUniqueOrThrow({ where: { id: dup } })).status).toBe('ACTIVE');
    });

    it('the pending request is listed', async () => {
      const res = await ctx.http().get(url('/patient-merges')).query({ status: 'REQUESTED' }).set(c.admin.auth()).expect(200);
      expect(res.body.map((r: { id: string }) => r.id)).toContain(requestId);
    });

    it('an admin of another hospital cannot decide it', async () => {
      await ctx.http().post(`${API}/hospitals/${c.hospB.id}/patient-merges/${requestId}/decision`).set(adminB.auth()).send({ decision: 'APPROVE' }).expect(404);
    });

    it('the hospital admin approves: records move to the survivor and history is kept', async () => {
      const res = await ctx.http().post(url(`/patient-merges/${requestId}/decision`)).set(c.admin.auth()).send({ decision: 'APPROVE', note: 'Checked ID' }).expect(201);
      expect(res.body).toMatchObject({ status: 'APPROVED', survivingPatientId: survivor });
      expect(res.body.moved.appointments).toBe(1);
      const merged = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: dup } });
      expect(merged).toMatchObject({ status: 'MERGED', mergedIntoId: survivor });
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: dupAppointmentId } })).patientId).toBe(survivor);
      const hist = await ctx.prisma.patientMergeHistory.findFirstOrThrow({ where: { mergedPatientId: dup } });
      expect(hist.approvedById).toBe(c.admin.user.id);
      expect(JSON.stringify(hist.snapshot)).toContain('Arjun Mehtha');
    });

    it('cannot be decided twice', async () => {
      const res = await ctx.http().post(url(`/patient-merges/${requestId}/decision`)).set(c.admin.auth()).send({ decision: 'REJECT' }).expect(409);
      expect(res.body.error.code).toBe('ALREADY_DECIDED');
    });

    it('the merged record cannot be edited or booked', async () => {
      await ctx.http().patch(url(`/patients/${dup}`)).set(c.reception.auth()).send({ city: 'X', reason: 'After merge' }).expect(409);
      const s = (await openSlots(ctx, c))[36]!;
      await ctx.http().post(url('/appointments')).set(c.reception.auth()).send({ patientId: dup, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(409);
    });

    it('the profile of the merged record points at the survivor', async () => {
      const res = await ctx.http().get(url(`/patients/${dup}`)).set(c.reception.auth()).expect(200);
      expect(res.body.mergedInto.id).toBe(survivor);
    });

    it('the requester cannot approve their own request', async () => {
      const a = (await createPatient(ctx.prisma)).id;
      const b = (await createPatient(ctx.prisma)).id;
      // A user holding both reception and admin roles still cannot approve their own request.
      const both = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST', 'HOSPITAL_ADMIN'] }], mfa: true }));
      const r = await ctx.http().post(url('/patient-merges')).set(both.auth()).send({ survivingPatientId: a, mergedPatientId: b, reason: 'Admin requested this merge' }).expect(201);
      const res = await ctx.http().post(url(`/patient-merges/${r.body.id}/decision`)).set(both.auth()).send({ decision: 'APPROVE' }).expect(403);
      expect(res.body.error.code).toBe('SAME_PERSON_APPROVAL');
    });

    it('a rejection leaves both records untouched', async () => {
      const a = (await createPatient(ctx.prisma)).id;
      const b = (await createPatient(ctx.prisma)).id;
      const r = await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send({ survivingPatientId: a, mergedPatientId: b, reason: 'Looks like the same person' }).expect(201);
      await ctx.http().post(url(`/patient-merges/${r.body.id}/decision`)).set(c.admin.auth()).send({ decision: 'REJECT', note: 'Different people' }).expect(201);
      expect((await ctx.prisma.patient.findUniqueOrThrow({ where: { id: b } })).status).toBe('ACTIVE');
    });

    it('refuses to merge two records that both have portal logins', async () => {
      const p1 = await portalPatient(ctx);
      const p2 = await portalPatient(ctx);
      const r = await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send({ survivingPatientId: p1.patientId, mergedPatientId: p2.patientId, reason: 'Two portal accounts, same person' }).expect(201);
      const res = await ctx.http().post(url(`/patient-merges/${r.body.id}/decision`)).set(c.admin.auth()).send({ decision: 'APPROVE' }).expect(409);
      expect(res.body.error.code).toBe('PORTAL_ACCOUNT_CONFLICT');
    });

    it('moves a portal login to the survivor when only the merged record has one', async () => {
      const portal = await portalPatient(ctx);
      const other = (await createPatient(ctx.prisma)).id;
      const r = await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send({ survivingPatientId: other, mergedPatientId: portal.patientId, reason: 'Portal record is the duplicate' }).expect(201);
      await ctx.http().post(url(`/patient-merges/${r.body.id}/decision`)).set(c.admin.auth()).send({ decision: 'APPROVE' }).expect(201);
      const me = await ctx.http().get(`${API}/patients/me`).set(portal.auth()).expect(200);
      expect(me.body.id).toBe(other);
    });

    it.each([
      [{ survivingPatientId: 'x', mergedPatientId: 'y', reason: 'Long enough reason' }],
      [{ survivingPatientId: '00000000-0000-4000-8000-000000000001', mergedPatientId: '00000000-0000-4000-8000-000000000001', reason: 'Same id twice here' }],
      [{ survivingPatientId: '00000000-0000-4000-8000-000000000001', mergedPatientId: '00000000-0000-4000-8000-000000000002', reason: 'short' }],
    ])('rejects invalid merge request %j', async (body) => {
      await ctx.http().post(url('/patient-merges')).set(c.reception.auth()).send(body).expect(400);
    });
  });
});
