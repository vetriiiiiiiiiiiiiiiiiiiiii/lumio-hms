import { API, createTestApp, type TestContext } from './helpers/app';
import { bearer, createOrgWithHospitals, createUser, TEST_PASSWORD } from './helpers/factory';

/** ENFORCE_PRIVILEGED_MFA=false: two-factor becomes optional for administrators. */
describe('Optional two-factor for administrators (e2e)', () => {
  let ctx: TestContext;
  let hospitalId: string;
  let otherHospitalId: string;
  const before = process.env.ENFORCE_PRIVILEGED_MFA;

  beforeAll(async () => {
    process.env.ENFORCE_PRIVILEGED_MFA = 'false';
    ctx = await createTestApp();
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 2);
    hospitalId = hospitals[0]!.id;
    otherHospitalId = hospitals[1]!.id;
  });
  afterAll(async () => {
    process.env.ENFORCE_PRIVILEGED_MFA = before;
    await ctx.close();
  });

  const signIn = (email: string) => ctx.http().post(`${API}/auth/login`).send({ email, password: TEST_PASSWORD }).expect(200);

  it('lets an administrator work straight after the password, still only in their own hospital', async () => {
    const admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }] });
    const { body } = await signIn(admin.email);
    expect(body.mfaEnrollmentRequired).toBe(false);
    const me = await ctx.http().get(`${API}/auth/me`).set(bearer(body.accessToken)).expect(200);
    expect(me.body.mfaEnrollmentRequired).toBe(false);
    await ctx.http().get(`${API}/hospitals/${hospitalId}/staff`).set(bearer(body.accessToken)).expect(200);
    const other = await ctx.http().get(`${API}/hospitals/${otherHospitalId}/staff`).set(bearer(body.accessToken));
    expect([403, 404]).toContain(other.status);
  });

  it('still asks for a code from an administrator who turned two-factor on', async () => {
    const admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
    const { body } = await signIn(admin.email);
    expect(body.mfaRequired).toBe(true);
    expect(body.accessToken).toBeUndefined();
  });
});
