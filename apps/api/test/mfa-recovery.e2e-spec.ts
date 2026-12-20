import { totp } from '../src/common/crypto/totp';
import { generateRecoveryCode, RECOVERY_CODE_COUNT } from '../src/auth/mfa.service';
import { API, createTestApp, type TestContext } from './helpers/app';
import { bearer, createOrgWithHospitals, createUser, login, TEST_PASSWORD, type TestUser } from './helpers/factory';

/** Two-factor recovery codes and administrator-assisted resets. */
describe('Two-factor recovery (e2e)', () => {
  let ctx: TestContext;
  let hospitalId: string;
  let otherHospitalId: string;
  let organizationId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const { org, hospitals } = await createOrgWithHospitals(ctx.prisma, 2);
    organizationId = org.id;
    hospitalId = hospitals[0]!.id;
    otherHospitalId = hospitals[1]!.id;
  });
  afterAll(() => ctx.close());

  /** Enrols two-factor through the API and returns the secret and recovery codes. */
  async function enrol(user: TestUser) {
    const t = await login(ctx, user);
    const setup = await ctx.http().post(`${API}/auth/mfa/setup`).set(bearer(t.accessToken)).expect(201);
    const en = await ctx.http().post(`${API}/auth/mfa/enable`).set(bearer(t.accessToken)).send({ code: totp(setup.body.secret) }).expect(200);
    return { secret: setup.body.secret as string, codes: en.body.recoveryCodes as string[], token: t.accessToken };
  }
  const challenge = async (u: TestUser) => (await ctx.http().post(`${API}/auth/login`).send({ email: u.email, password: TEST_PASSWORD }).expect(200)).body.challengeToken as string;
  const staffIdOf = async (userId: string, hId = hospitalId) => (await ctx.prisma.staff.findFirstOrThrow({ where: { userId, hospitalId: hId } })).id;

  describe('recovery codes', () => {
    it('gives 10 readable one-time codes when two-factor is switched on, stored only as keyed hashes', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes, token } = await enrol(user);
      expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
      expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
      for (const c of codes) expect(c).toMatch(/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/);
      const rows = await ctx.prisma.mfaRecoveryCode.findMany({ where: { userId: user.id } });
      expect(rows).toHaveLength(10);
      for (const r of rows) {
        expect(r.codeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(codes.some((c) => r.codeHash.includes(c.replace('-', '')))).toBe(false);
      }
      const me = await ctx.http().get(`${API}/auth/me`).set(bearer(token)).expect(200);
      expect(me.body.mfaRecoveryCodesRemaining).toBe(10);
    });

    it('signs in with a recovery code once; the same code never works again', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes } = await enrol(user);
      const ok = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: codes[0]!.toUpperCase().replace('-', ' ') }).expect(200);
      expect(ok.body.accessToken).toBeTruthy();
      const again = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: codes[0] }).expect(401);
      expect(again.body.error.code).toBe('MFA_CODE_INVALID');
      const me = await ctx.http().get(`${API}/auth/me`).set(bearer(ok.body.accessToken)).expect(200);
      expect(me.body.mfaRecoveryCodesRemaining).toBe(9);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa_recovery_code_used', entityId: user.id } });
      expect(audit.metadata).toMatchObject({ remaining: 9 });
    });

    it('lets only one of two simultaneous sign-ins use the same code', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes } = await enrol(user);
      const [c1, c2] = [await challenge(user), await challenge(user)];
      const results = await Promise.all([c1, c2].map((challengeToken) => ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken, recoveryCode: codes[1] })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    });

    it("does not accept another person's code, a made-up code, or a code after two-factor is off", async () => {
      const a = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const b = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const ea = await enrol(a);
      await enrol(b);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(b), recoveryCode: ea.codes[0] }).expect(401);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(a), recoveryCode: generateRecoveryCode() }).expect(401);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(a), recoveryCode: 'not a code' }).expect(400);
      await ctx.prisma.mfaConfiguration.update({ where: { userId: a.id }, data: { lastUsedStep: null } });
      await ctx.http().post(`${API}/auth/mfa/disable`).set(bearer(ea.token)).send({ code: totp(ea.secret, Date.now() + 30_000), password: TEST_PASSWORD }).expect(204);
      expect(await ctx.prisma.mfaRecoveryCode.count({ where: { userId: a.id } })).toBe(0);
    });

    it('wrong codes count as failed sign-ins and lock the account, even when the password is right each time', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      await enrol(user);
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user).catch(() => 'x'.repeat(30)), recoveryCode: generateRecoveryCode() })).status);
      const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.lockedUntil).not.toBeNull();
      expect(statuses.filter((s) => s === 401).length).toBeGreaterThanOrEqual(5);
      // Locked: even the right password is refused until the lock ends.
      await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: TEST_PASSWORD }).expect(423);
    });

    it('a successful second step clears earlier failures', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes } = await enrol(user);
      for (let i = 0; i < 3; i++) await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: generateRecoveryCode() }).expect(401);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).failedLoginCount).toBe(3);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: codes[0] }).expect(200);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).failedLoginCount).toBe(0);
    });

    it('replaces the codes only with a current authenticator code; the old set stops working', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes, secret, token } = await enrol(user);
      await ctx.http().post(`${API}/auth/mfa/recovery-codes`).set(bearer(token)).send({ code: '000000' }).expect(400);
      await ctx.http().post(`${API}/auth/mfa/recovery-codes`).set(bearer(token)).send({}).expect(400);
      const fresh = await ctx.http().post(`${API}/auth/mfa/recovery-codes`).set(bearer(token)).send({ code: totp(secret, Date.now() + 30_000) }).expect(200);
      expect(fresh.body.recoveryCodes).toHaveLength(10);
      expect(fresh.body.recoveryCodes.some((c: string) => codes.includes(c))).toBe(false);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: codes[2] }).expect(401);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: fresh.body.recoveryCodes[0] }).expect(200);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'auth.mfa_recovery_codes_regenerated', entityId: user.id } })).toBe(1);
    });

    it('the database refuses to un-use or rewrite a recovery code', async () => {
      const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const { codes } = await enrol(user);
      await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(user), recoveryCode: codes[0] }).expect(200);
      const used = await ctx.prisma.mfaRecoveryCode.findFirstOrThrow({ where: { userId: user.id, usedAt: { not: null } } });
      await expect(ctx.prisma.mfaRecoveryCode.update({ where: { id: used.id }, data: { usedAt: null } })).rejects.toThrow(/cannot be changed/);
      const unused = await ctx.prisma.mfaRecoveryCode.findFirstOrThrow({ where: { userId: user.id, usedAt: null } });
      await expect(ctx.prisma.mfaRecoveryCode.update({ where: { id: unused.id }, data: { codeHash: 'a'.repeat(64) } })).rejects.toThrow(/cannot be rewritten/);
      await expect(ctx.prisma.mfaRecoveryCode.create({ data: { userId: user.id, codeHash: 'plain-code' } })).rejects.toThrow();
    });
  });

  describe('administrator reset (hospital)', () => {
    let admin: TestUser;
    let adminToken: string;
    beforeAll(async () => {
      admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      adminToken = (await login(ctx, admin)).accessToken;
    });
    const reset = (staffId: string, token = adminToken, reason = 'Lost phone; identity checked in person') => ctx.http().post(`${API}/hospitals/${hospitalId}/staff/${staffId}/mfa-reset`).set(bearer(token)).send({ reason });

    it('removes two-factor, ends every session, audits the reason and emails the person', async () => {
      const nurse = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['NURSE'] }] });
      const { codes } = await enrol(nurse);
      const s1 = await login(ctx, { ...nurse, totpSecret: undefined }).catch(() => null);
      expect(s1).toBeNull(); // two-factor is now required
      const t = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: await challenge(nurse), recoveryCode: codes[0] }).expect(200);
      const before = ctx.email.sent.length;
      const openSessions = await ctx.prisma.session.count({ where: { userId: nurse.id, revokedAt: null } });
      expect(openSessions).toBeGreaterThanOrEqual(2);

      await reset(await staffIdOf(nurse.id)).expect(204);

      expect(await ctx.prisma.mfaConfiguration.findUnique({ where: { userId: nurse.id } })).toBeNull();
      expect(await ctx.prisma.mfaRecoveryCode.count({ where: { userId: nurse.id } })).toBe(0);
      await ctx.http().get(`${API}/auth/me`).set(bearer(t.body.accessToken)).expect(401);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa_reset', entityId: nurse.id } });
      expect(audit).toMatchObject({ actorUserId: admin.id, hospitalId, organizationId });
      expect(audit.metadata).toMatchObject({ reason: 'Lost phone; identity checked in person', sessionsEnded: openSessions });
      expect(await ctx.prisma.session.count({ where: { userId: nurse.id, revokedAt: null } })).toBe(0);
      const mail = ctx.email.sent.slice(before).find((m) => m.to === nurse.email);
      expect(mail).toMatchObject({ template: 'mfa_reset' });
      expect(mail!.text).not.toMatch(/code|secret/i);

      // Signs in with the password alone now (a nurse does not need two-factor) and can enrol again.
      const again = await ctx.http().post(`${API}/auth/login`).send({ email: nurse.email, password: TEST_PASSWORD }).expect(200);
      expect(again.body.accessToken).toBeTruthy();
      await ctx.http().post(`${API}/auth/mfa/setup`).set(bearer(again.body.accessToken)).expect(201);
    });

    it('makes a privileged person set two-factor up again at the next sign-in', async () => {
      const second = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      await reset(await staffIdOf(second.id)).expect(204);
      const t = await ctx.http().post(`${API}/auth/login`).send({ email: second.email, password: TEST_PASSWORD }).expect(200);
      expect(t.body.mfaEnrollmentRequired).toBe(true);
      await ctx.http().get(`${API}/hospitals/${hospitalId}/staff`).set(bearer(t.body.accessToken)).expect(403);
    });

    it('refuses: yourself, no reason, nobody enrolled, or a person from another hospital', async () => {
      expect((await reset(await staffIdOf(admin.id))).body.error.code).toBe('SELF_MFA_RESET');
      const nurse = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['NURSE'] }] });
      await reset(await staffIdOf(nurse.id), adminToken, 'lost').expect(400);
      expect((await reset(await staffIdOf(nurse.id))).body.error.code).toBe('MFA_NOT_ENABLED');
      const other = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: otherHospitalId, roles: ['NURSE'] }], mfa: true });
      await reset(await staffIdOf(other.id, otherHospitalId)).expect(404);
      expect(await ctx.prisma.mfaConfiguration.findUnique({ where: { userId: other.id } })).not.toBeNull();
    });

    it('sends people with access elsewhere to an organization or Lumio administrator', async () => {
      const both = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['DOCTOR'] }, { hospitalId: otherHospitalId, roles: ['DOCTOR'] }], mfa: true });
      const r = await reset(await staffIdOf(both.id)).expect(403);
      expect(r.body.error.code).toBe('MFA_RESET_OUTSIDE_SCOPE');
      const orgAdmin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }], orgRoles: [{ organizationId, roles: ['ORGANIZATION_ADMIN'] }], mfa: true });
      expect((await reset(await staffIdOf(orgAdmin.id))).body.error.code).toBe('MFA_RESET_OUTSIDE_SCOPE');
    });

    it('needs the staff.mfa.reset permission', async () => {
      const receptionist = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const rt = (await login(ctx, receptionist)).accessToken;
      const nurse = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['NURSE'] }], mfa: true });
      await reset(await staffIdOf(nurse.id), rt).expect(403);
      await ctx.http().post(`${API}/hospitals/${hospitalId}/staff/${await staffIdOf(nurse.id)}/mfa-reset`).send({ reason: 'no token at all here' }).expect(401);
    });
  });

  describe('administrator reset (platform)', () => {
    let superAdmin: TestUser;
    let token: string;
    beforeAll(async () => {
      superAdmin = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true });
      token = (await login(ctx, superAdmin)).accessToken;
    });
    const reset = (userId: string, t = token) => ctx.http().post(`${API}/platform/users/${userId}/mfa-reset`).set(bearer(t)).send({ reason: 'Escalated by the organization; verified by video call' });

    it('resets a staff member a hospital admin could not, and another platform account', async () => {
      const both = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['DOCTOR'] }, { hospitalId: otherHospitalId, roles: ['DOCTOR'] }], mfa: true });
      await reset(both.id).expect(204);
      expect(await ctx.prisma.mfaConfiguration.findUnique({ where: { userId: both.id } })).toBeNull();
      const support = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true });
      await reset(support.id).expect(204);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa_reset', entityId: support.id } });
      expect(audit).toMatchObject({ actorUserId: superAdmin.id, accessVia: 'platform', hospitalId: null });
    });

    it('never touches patients, never yourself, and needs platform.users.manage', async () => {
      const patientUser = await ctx.prisma.user.create({ data: { email: `pt-${Date.now()}@lumio.test`, fullName: 'Patient Person', userType: 'PATIENT', status: 'ACTIVE', passwordHash: 'x' } });
      await reset(patientUser.id).expect(404);
      expect((await reset(superAdmin.id)).body.error.code).toBe('SELF_MFA_RESET');
      const hospitalAdmin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const ht = (await login(ctx, hospitalAdmin)).accessToken;
      await reset(superAdmin.id, ht).expect(403);
    });
  });
});
