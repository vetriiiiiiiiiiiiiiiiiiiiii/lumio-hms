import { JwtService } from '@nestjs/jwt';
import { totp } from '../src/common/crypto/totp';
import { API, createTestApp, type TestContext } from './helpers/app';
import { bearer, createOrgWithHospitals, createUser, login, TEST_PASSWORD } from './helpers/factory';

describe('Authentication (e2e)', () => {
  let ctx: TestContext;
  let hospitalId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 1);
    hospitalId = hospitals[0]!.id;
  });
  afterAll(() => ctx.close());

  const receptionist = () => createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });

  describe('login', () => {
    it('signs in with valid credentials and records the attempt', async () => {
      const user = await receptionist();
      const tokens = await login(ctx, user);
      expect(tokens.accessToken).toBeTruthy();
      expect(tokens.mfaEnrollmentRequired).toBe(false);
      const me = await ctx.http().get(`${API}/auth/me`).set(bearer(tokens.accessToken)).expect(200);
      expect(me.body.email).toBe(user.email);
      expect(me.body.hospitals.map((h: { hospitalId: string }) => h.hospitalId)).toEqual([hospitalId]);
      expect(me.body.hospitals[0].permissions).toEqual(expect.arrayContaining(['appointment.create', 'patient.register']));
      expect(me.body.hospitals[0].permissions).not.toContain('staff.manage');
      const audits = await ctx.prisma.loginAudit.findMany({ where: { userId: user.id } });
      expect(audits.map((a) => a.outcome)).toContain('SUCCESS');
    });

    it('rejects a wrong password and an unknown email with the same generic error', async () => {
      const user = await receptionist();
      const wrong = await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: 'not-the-password' }).expect(401);
      const unknown = await ctx.http().post(`${API}/auth/login`).send({ email: 'nobody@lumio.test', password: 'whatever-password' }).expect(401);
      expect(wrong.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
      expect(unknown.body.error).toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS', message: wrong.body.error.message });
    });

    it('locks the account after 5 consecutive failures, even for the right password', async () => {
      const user = await receptionist();
      for (let i = 0; i < 5; i++) {
        await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: 'bad-password-x' }).expect(401);
      }
      const locked = await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: TEST_PASSWORD }).expect(423);
      expect(locked.body.error.code).toBe('AUTH_ACCOUNT_LOCKED');
    });

    it('rejects disabled accounts', async () => {
      const user = await receptionist();
      await ctx.prisma.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
      const res = await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: TEST_PASSWORD }).expect(403);
      expect(res.body.error.code).toBe('AUTH_ACCOUNT_DISABLED');
    });

    it('validates input and returns field details', async () => {
      const res = await ctx.http().post(`${API}/auth/login`).send({ email: 'not-an-email' }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details.length).toBeGreaterThan(0);
    });
  });

  describe('tokens and sessions', () => {
    it('rejects missing, malformed and expired access tokens', async () => {
      await ctx.http().get(`${API}/auth/me`).expect(401);
      await ctx.http().get(`${API}/auth/me`).set(bearer('garbage')).expect(401);
      const user = await receptionist();
      const tokens = await login(ctx, user);
      const session = await ctx.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      const expired = await new JwtService().signAsync(
        { sub: user.id, sid: session.id, typ: 'access', exp: Math.floor(Date.now() / 1000) - 10 },
        { secret: process.env.JWT_ACCESS_SECRET!, algorithm: 'HS256' },
      );
      const res = await ctx.http().get(`${API}/auth/me`).set(bearer(expired)).expect(401);
      expect(res.body.error.code).toBe('AUTH_TOKEN_INVALID');
      expect(tokens.accessToken).not.toBe(expired);
    });

    it('rotates refresh tokens and revokes the session when a used token is replayed', async () => {
      const user = await receptionist();
      const first = await login(ctx, user);
      const second = await ctx.http().post(`${API}/auth/refresh`).send({ refreshToken: first.refreshToken }).expect(200);
      expect(second.body.refreshToken).not.toBe(first.refreshToken);
      await ctx.http().get(`${API}/auth/me`).set(bearer(second.body.accessToken)).expect(200);

      // Replay of the consumed token = theft signal → whole session revoked.
      const replay = await ctx.http().post(`${API}/auth/refresh`).send({ refreshToken: first.refreshToken }).expect(401);
      expect(replay.body.error.code).toBe('AUTH_REFRESH_INVALID');
      const after = await ctx.http().get(`${API}/auth/me`).set(bearer(second.body.accessToken)).expect(401);
      expect(after.body.error.code).toBe('AUTH_SESSION_REVOKED');
      await ctx.http().post(`${API}/auth/refresh`).send({ refreshToken: second.body.refreshToken }).expect(401);
      const audit = await ctx.prisma.auditLog.findFirst({ where: { actorUserId: user.id, action: 'auth.refresh_token_reuse_detected' } });
      expect(audit).not.toBeNull();
    });

    it('logout revokes the access token immediately', async () => {
      const user = await receptionist();
      const t = await login(ctx, user);
      await ctx.http().post(`${API}/auth/logout`).set(bearer(t.accessToken)).expect(204);
      await ctx.http().get(`${API}/auth/me`).set(bearer(t.accessToken)).expect(401);
      await ctx.http().post(`${API}/auth/refresh`).send({ refreshToken: t.refreshToken }).expect(401);
    });

    it('lists and revokes own sessions only', async () => {
      const user = await receptionist();
      const other = await receptionist();
      const a = await login(ctx, user);
      const b = await login(ctx, user);
      const o = await login(ctx, other);
      const list = await ctx.http().get(`${API}/auth/sessions`).set(bearer(a.accessToken)).expect(200);
      expect(list.body).toHaveLength(2);
      const otherSession = (await ctx.http().get(`${API}/auth/sessions`).set(bearer(o.accessToken))).body[0].id;
      await ctx.http().delete(`${API}/auth/sessions/${otherSession}`).set(bearer(a.accessToken)).expect(404);
      const bId = list.body.find((s: { current: boolean }) => !s.current).id;
      await ctx.http().delete(`${API}/auth/sessions/${bId}`).set(bearer(a.accessToken)).expect(204);
      await ctx.http().get(`${API}/auth/me`).set(bearer(b.accessToken)).expect(401);
      await ctx.http().get(`${API}/auth/me`).set(bearer(o.accessToken)).expect(200);
    });
  });

  describe('passwords', () => {
    it('forgot-password never reveals whether an account exists', async () => {
      const res = await ctx.http().post(`${API}/auth/password/forgot`).send({ email: 'ghost@lumio.test' }).expect(202);
      expect(res.body.message).toMatch(/If an account exists/);
      expect(ctx.email.sent.find((m) => m.to === 'ghost@lumio.test')).toBeUndefined();
    });

    it('resets the password with a single-use emailed token and revokes all sessions', async () => {
      const user = await receptionist();
      const old = await login(ctx, user);
      await ctx.http().post(`${API}/auth/password/forgot`).send({ email: user.email }).expect(202);
      const token = ctx.email.lastTokenFor(user.email, 'password_reset');
      const newPassword = 'a-brand-new-password-2026';
      await ctx.http().post(`${API}/auth/password/reset`).send({ token, newPassword }).expect(204);
      await ctx.http().post(`${API}/auth/password/reset`).send({ token, newPassword: 'another-password-123' }).expect(400);
      await ctx.http().get(`${API}/auth/me`).set(bearer(old.accessToken)).expect(401);
      await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: TEST_PASSWORD }).expect(401);
      await login(ctx, user, newPassword);
    });

    it('rejects short passwords on reset', async () => {
      const user = await receptionist();
      await ctx.http().post(`${API}/auth/password/forgot`).send({ email: user.email }).expect(202);
      const token = ctx.email.lastTokenFor(user.email, 'password_reset');
      const res = await ctx.http().post(`${API}/auth/password/reset`).send({ token, newPassword: 'short' }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('changing the password keeps the current session and ends the others', async () => {
      const user = await receptionist();
      const current = await login(ctx, user);
      const other = await login(ctx, user);
      await ctx.http().post(`${API}/auth/password/change`).set(bearer(current.accessToken)).send({ currentPassword: 'wrong-current-pass', newPassword: 'changed-password-2026' }).expect(400);
      await ctx.http().post(`${API}/auth/password/change`).set(bearer(current.accessToken)).send({ currentPassword: TEST_PASSWORD, newPassword: 'changed-password-2026' }).expect(204);
      await ctx.http().get(`${API}/auth/me`).set(bearer(current.accessToken)).expect(200);
      await ctx.http().get(`${API}/auth/me`).set(bearer(other.accessToken)).expect(401);
    });
  });

  describe('multi-factor authentication', () => {
    it('enrols TOTP, then requires it at login, and rejects code replay', async () => {
      const user = await receptionist();
      const t = await login(ctx, user);
      const setup = await ctx.http().post(`${API}/auth/mfa/setup`).set(bearer(t.accessToken)).expect(201);
      expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
      const stored = await ctx.prisma.mfaConfiguration.findUniqueOrThrow({ where: { userId: user.id } });
      expect(stored.secretEncrypted).not.toContain(setup.body.secret); // encrypted at rest

      await ctx.http().post(`${API}/auth/mfa/enable`).set(bearer(t.accessToken)).send({ code: '000000' }).expect(400);
      const enrolCode = totp(setup.body.secret);
      await ctx.http().post(`${API}/auth/mfa/enable`).set(bearer(t.accessToken)).send({ code: enrolCode }).expect(200);

      const step1 = await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password: TEST_PASSWORD }).expect(200);
      expect(step1.body).toEqual({ mfaRequired: true, challengeToken: expect.any(String) });
      expect(step1.body.accessToken).toBeUndefined();

      // Re-using the enrolment code is a replay → rejected.
      const replay = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: step1.body.challengeToken, code: enrolCode }).expect(401);
      expect(replay.body.error.code).toBe('MFA_CODE_INVALID');

      const next = totp(setup.body.secret, Date.now() + 30_000);
      const ok = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: step1.body.challengeToken, code: next }).expect(200);
      expect(ok.body.accessToken).toBeTruthy();
    });

    it('rejects a forged challenge token', async () => {
      const res = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: 'x'.repeat(40), code: '123456' }).expect(401);
      expect(res.body.error.code).toBe('MFA_CHALLENGE_INVALID');
    });

    it('restricts privileged users without MFA to enrolment endpoints', async () => {
      const admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }] });
      const t = await login(ctx, admin);
      expect(t.mfaEnrollmentRequired).toBe(true);
      const blocked = await ctx.http().get(`${API}/hospitals/${hospitalId}/staff`).set(bearer(t.accessToken)).expect(403);
      expect(blocked.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');
      await ctx.http().get(`${API}/auth/me`).set(bearer(t.accessToken)).expect(200);

      const setup = await ctx.http().post(`${API}/auth/mfa/setup`).set(bearer(t.accessToken)).expect(201);
      await ctx.http().post(`${API}/auth/mfa/enable`).set(bearer(t.accessToken)).send({ code: totp(setup.body.secret) }).expect(200);
      // Same token now works: enforcement is evaluated per request.
      await ctx.http().get(`${API}/hospitals/${hospitalId}/staff`).set(bearer(t.accessToken)).expect(200);
      // And a privileged user cannot switch MFA off.
      const off = await ctx.http().post(`${API}/auth/mfa/disable`).set(bearer(t.accessToken)).send({ code: totp(setup.body.secret, Date.now() + 30_000), password: TEST_PASSWORD }).expect(403);
      expect(off.body.error.code).toBe('MFA_REQUIRED_BY_ROLE');
    });
  });

  it('sets security headers and a request id', async () => {
    const res = await ctx.http().get(`${API}/health`).expect(200);
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
