import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser, login, TEST_PASSWORD } from './helpers/factory';
import { actor, portalPatient, setupClinic, type Clinic } from './helpers/scheduling';

/** One email for staff and patient: staff add a patient profile; a patient can be invited as staff. */
describe('One email for staff and patient (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  const profile = { password: TEST_PASSWORD, phone: '+91 98400 77001', dateOfBirth: '1988-03-14', acceptTerms: true };

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
  });
  afterAll(() => ctx.close());

  describe('a staff member adds a patient profile', () => {
    let staff: Awaited<ReturnType<typeof createUser>>;
    let auth: () => Record<string, string>;

    beforeAll(async () => {
      staff = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] });
      auth = (await actor(ctx, staff)).auth;
    });

    it('has no patient access before', async () => {
      const res = await ctx.http().get(`${API}/patients/me`).set(auth()).expect(403);
      expect(res.body.error.code).toBe('NO_PATIENT_PROFILE');
    });

    it('needs the current password', async () => {
      const res = await ctx.http().post(`${API}/auth/me/patient-profile`).set(auth()).send({ ...profile, password: 'not-my-password-1' }).expect(403);
      expect(res.body.error.code).toBe('AUTH_PASSWORD_INCORRECT');
      await ctx.http().post(`${API}/auth/me/patient-profile`).set(auth()).send({ ...profile, acceptTerms: false }).expect(400);
    });

    it('creates a new patient ID linked to the same sign-in', async () => {
      const res = await ctx.http().post(`${API}/auth/me/patient-profile`).set(auth()).send(profile).expect(201);
      expect(res.body.globalPatientId).toMatch(/^LUM-P-\d{6}$/);
      const me = (await ctx.http().get(`${API}/auth/me`).set(auth()).expect(200)).body;
      expect(me).toMatchObject({ userType: 'STAFF', patient: { globalPatientId: res.body.globalPatientId } });
      expect(me.hospitals[0].roles).toEqual(['RECEPTIONIST']);
      const p = await ctx.prisma.patient.findFirstOrThrow({ where: { globalPatientId: res.body.globalPatientId }, include: { contacts: true, consents: true } });
      expect(p.fullName).toBe(`Test ${staff.email}`);
      expect(p.contacts.map((x) => x.value).sort()).toEqual([profile.phone, staff.email].sort());
      expect(p.consents.map((x) => x.type)).toEqual(['REGISTRATION_TERMS']);
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'patient.registered', entityId: p.id } });
      expect(audit?.metadata).toMatchObject({ linkedToExistingAccount: true, accountType: 'STAFF' });
    });

    it('can now use the patient portal and still the hospital app, with one sign-in', async () => {
      const mine = (await ctx.http().get(`${API}/patients/me`).set(auth()).expect(200)).body;
      expect(mine.fullName).toBe(`Test ${staff.email}`);
      await ctx.http().get(`${API}/patients/me/documents`).set(auth()).expect(200);
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients?q=zz`).set(auth()).expect(200);
    });

    it('cannot add a second profile', async () => {
      expect((await ctx.http().post(`${API}/auth/me/patient-profile`).set(auth()).send(profile).expect(409)).body.error.code).toBe('PATIENT_PROFILE_EXISTS');
    });

    it('keeps staff access limited to their hospital (no patient-side widening)', async () => {
      await ctx.http().get(`${API}/hospitals/${c.hospB.id}/patients?q=zz`).set(auth()).expect(403);
    });
  });

  describe('a patient is invited as staff', () => {
    let pt: Awaited<ReturnType<typeof portalPatient>>;

    beforeAll(async () => {
      pt = await portalPatient(ctx);
    });

    it('turns the account into a staff account that keeps its patient profile', async () => {
      ctx.email.sent.length = 0;
      const res = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/staff`).set(c.admin.auth()).send({ email: pt.email, fullName: 'Ignored Name', roleCodes: ['RECEPTIONIST'], departmentIds: [] }).expect(201);
      expect(res.body.userId).toBe(pt.userId);
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id: pt.userId }, include: { portalAccounts: true } });
      expect(user.userType).toBe('STAFF');
      expect(user.portalAccounts.map((a) => a.patientId)).toEqual([pt.patientId]);
      // They are told; no password-setting link, since they already have a password.
      const mail = ctx.email.sent.find((m) => m.to === pt.email)!;
      expect(mail.template).toBe('staff_access_added');
      expect(mail.text).not.toContain('token=');
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'staff.created', entityId: res.body.staffId } });
      expect(audit?.metadata).toMatchObject({ fromPatientAccount: true, newUser: false });
    });

    it('signs in once and works on both sides', async () => {
      const { accessToken } = await login(ctx, { email: pt.email } as never, 'patient-password-123');
      const h = { Authorization: `Bearer ${accessToken}` };
      expect((await ctx.http().get(`${API}/patients/me`).set(h).expect(200)).body.id).toBe(pt.patientId);
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients?q=zz`).set(h).expect(200);
    });

    it('refuses Lumio platform emails', async () => {
      const platform = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'] });
      const res = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/staff`).set(c.admin.auth()).send({ email: platform.email, fullName: 'X Y', roleCodes: ['RECEPTIONIST'], departmentIds: [] }).expect(409);
      expect(res.body.error.code).toBe('EMAIL_IN_USE_BY_OTHER_ACCOUNT_TYPE');
    });
  });

  it('still refuses patient-only accounts on staff routes', async () => {
    const pt = await portalPatient(ctx);
    await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients?q=zz`).set(pt.auth()).expect(403);
    await ctx.http().post(`${API}/auth/me/patient-profile`).set(pt.auth()).send({ ...profile, password: 'patient-password-123' }).expect(409);
  });

  it('tells someone registering with a taken email that staff can add a profile after signing in', async () => {
    const staff = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] });
    const res = await ctx.http().post(`${API}/auth/register`).send({ fullName: 'Some One', email: staff.email, phone: '+91 98400 77002', dateOfBirth: '1990-01-01', password: 'long-enough-password-1', acceptTerms: true }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'AUTH_EMAIL_IN_USE' });
    expect(res.body.error.message).toContain('add a patient profile');
  });
});
