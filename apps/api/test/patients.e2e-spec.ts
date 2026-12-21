import { API, createTestApp, type TestContext } from './helpers/app';
import { bearer, createOrgWithHospitals } from './helpers/factory';

describe('Patient identity & portal sign-up (e2e)', () => {
  let ctx: TestContext;
  let n = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());

  const registration = (overrides: Record<string, unknown> = {}) => ({
    fullName: 'Asha Raman',
    email: `asha.${++n}.${Date.now()}@lumio.test`,
    // One account per mobile number, so each registration here has its own.
    phone: `97${String(Date.now()).slice(-5)}${String(++n).padStart(3, '0')}`,
    dateOfBirth: '1990-04-12',
    password: 'asha-secure-password',
    acceptTerms: true,
    ...overrides,
  });

  it('registers a patient with a global LUM-P id, consent and portal account', async () => {
    const body = registration({ phone: '98765 43210' });
    const res = await ctx.http().post(`${API}/auth/register`).send(body).expect(201);
    expect(res.body.globalPatientId).toMatch(/^LUM-P-\d{6,}$/);
    expect(res.body.verificationEmailSent).toBe(true);

    const patient = await ctx.prisma.patient.findUniqueOrThrow({
      where: { globalPatientId: res.body.globalPatientId },
      include: { contacts: true, consents: true, portalAccount: true },
    });
    expect(patient.registrationSource).toBe('PORTAL');
    expect(patient.contacts.find((c) => c.type === 'PHONE')?.normalizedValue).toBe('+919876543210');
    expect(patient.consents).toEqual([expect.objectContaining({ type: 'REGISTRATION_TERMS', status: 'GRANTED' })]);
    expect(patient.portalAccount).not.toBeNull();
  });

  it('allocates unique sequential ids under concurrent registrations', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => ctx.http().post(`${API}/auth/register`).send(registration())));
    const ids = results.map((r) => r.body.globalPatientId as string);
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(ids).size).toBe(10);
  });

  it('never merges: the same name and birth date on another number creates a separate patient record', async () => {
    const a = await ctx.http().post(`${API}/auth/register`).send(registration()).expect(201);
    const b = await ctx.http().post(`${API}/auth/register`).send(registration()).expect(201);
    expect(a.body.globalPatientId).not.toBe(b.body.globalPatientId);
  });

  it('keeps one account per mobile number (family members are added to that account)', async () => {
    await ctx.http().post(`${API}/auth/register`).send(registration({ phone: '9000000001' })).expect(201);
    const again = await ctx.http().post(`${API}/auth/register`).send(registration({ phone: '+91 90000 00001' })).expect(409);
    expect(again.body.error.code).toBe('AUTH_PHONE_IN_USE');
  });

  it('rejects duplicate email, missing consent, future birth dates and weak passwords', async () => {
    const body = registration();
    await ctx.http().post(`${API}/auth/register`).send(body).expect(201);
    const dup = await ctx.http().post(`${API}/auth/register`).send({ ...body, email: body.email.toUpperCase() }).expect(409);
    expect(dup.body.error.code).toBe('AUTH_EMAIL_IN_USE');
    await ctx.http().post(`${API}/auth/register`).send(registration({ acceptTerms: false })).expect(400);
    await ctx.http().post(`${API}/auth/register`).send(registration({ password: 'short' })).expect(400);
    const future = new Date(Date.now() + 86_400_000 * 30).toISOString().slice(0, 10);
    await ctx.http().post(`${API}/auth/register`).send(registration({ dateOfBirth: future })).expect(400);
  });

  it('verifies email via the emailed link and serves the own profile', async () => {
    const body = registration();
    const reg = await ctx.http().post(`${API}/auth/register`).send(body).expect(201);
    const token = ctx.email.lastTokenFor(body.email, 'email_verification');
    await ctx.http().post(`${API}/auth/verify-email`).send({ token }).expect(204);
    await ctx.http().post(`${API}/auth/verify-email`).send({ token }).expect(400);

    const login = await ctx.http().post(`${API}/auth/login`).send({ email: body.email, password: body.password }).expect(200);
    const me = await ctx.http().get(`${API}/auth/me`).set(bearer(login.body.accessToken)).expect(200);
    expect(me.body).toMatchObject({ userType: 'PATIENT', emailVerified: true, hospitals: [], patient: { globalPatientId: reg.body.globalPatientId } });
    const profile = await ctx.http().get(`${API}/patients/me`).set(bearer(login.body.accessToken)).expect(200);
    expect(profile.body.globalPatientId).toBe(reg.body.globalPatientId);
    expect(profile.body.contacts.find((c: { type: string }) => c.type === 'EMAIL').verifiedAt).not.toBeNull();
  });

  it('patients cannot reach staff or hospital endpoints', async () => {
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 1);
    const body = registration();
    await ctx.http().post(`${API}/auth/register`).send(body).expect(201);
    const login = await ctx.http().post(`${API}/auth/login`).send({ email: body.email, password: body.password }).expect(200);
    const t = bearer(login.body.accessToken);
    await ctx.http().get(`${API}/hospitals/${hospitals[0]!.id}`).set(t).expect(403);
    await ctx.http().get(`${API}/hospitals/${hospitals[0]!.id}/staff`).set(t).expect(403);
    await ctx.http().get(`${API}/roles`).set(t).expect(403);
    await ctx.http().get(`${API}/organizations`).set(t).expect(403);
    const list = await ctx.http().get(`${API}/hospitals`).set(t).expect(200);
    expect(list.body).toEqual([]);
  });

  it('staff cannot use the patient self-service endpoint', async () => {
    const { createUser, login } = await import('./helpers/factory');
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 1);
    const staff = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospitals[0]!.id, roles: ['RECEPTIONIST'] }] });
    const t = await login(ctx, staff);
    await ctx.http().get(`${API}/patients/me`).set(bearer(t.accessToken)).expect(403);
  });
});

describe('Public hospital directory (e2e)', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());

  it('lists only active hospitals with public fields, no login needed', async () => {
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 2);
    await ctx.prisma.department.create({ data: { hospitalId: hospitals[0]!.id, code: 'CARD', name: 'Cardiology', type: 'CLINICAL' } });
    await ctx.prisma.department.create({ data: { hospitalId: hospitals[0]!.id, code: 'ADM', name: 'Admin Office', type: 'ADMINISTRATIVE' } });
    await ctx.prisma.hospital.update({ where: { id: hospitals[1]!.id }, data: { status: 'SUSPENDED' } });
    const res = await ctx.http().get(`${API}/directory/hospitals`).expect(200);
    const ids = res.body.map((h: { id: string }) => h.id);
    expect(ids).toContain(hospitals[0]!.id);
    expect(ids).not.toContain(hospitals[1]!.id);
    const h = res.body.find((x: { id: string }) => x.id === hospitals[0]!.id);
    expect(h.departments.map((d: { name: string }) => d.name)).toEqual(['Cardiology']);
    expect(h.settings).toBeUndefined();
  });
});
