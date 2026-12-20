import { totp } from '../src/common/crypto/totp';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createOrgWithHospitals, createUser, login, TEST_PASSWORD, type TestUser } from './helpers/factory';
import { SoftPasskey } from './helpers/webauthn';

const ORIGIN = new URL(process.env.PUBLIC_PORTAL_URL!).origin;
const RP_ID = new URL(process.env.PUBLIC_PORTAL_URL!).hostname;

describe('Passkeys as a second sign-in step (e2e)', () => {
  let ctx: TestContext;
  let hospitalId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    hospitalId = (await createOrgWithHospitals(ctx.prisma, 1)).hospitals[0]!.id;
  });
  afterAll(() => ctx.close());

  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const web = (r: ReturnType<TestContext['http']>['post'] extends (...a: never[]) => infer T ? T : never) => r.set('Origin', ORIGIN);
  /** A fresh authenticator code (clears the replay guard so a code from the same 30 s can be used again). */
  const code = async (u: TestUser) => {
    await ctx.prisma.mfaConfiguration.update({ where: { userId: u.id }, data: { lastUsedStep: null } });
    return totp(u.totpSecret!);
  };
  const password = (u: TestUser) => ctx.http().post(`${API}/auth/login`).send({ email: u.email, password: TEST_PASSWORD }).expect(200);
  const tokenFrom = (url: string) => new URL(url).searchParams.get('token')!;

  /** Adds a passkey through the one-time website link, as the website page does. */
  async function addPasskey(u: TestUser, access: string, key = new SoftPasskey(RP_ID, ORIGIN), name = 'Work laptop') {
    const start = await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: await code(u) }).expect(201);
    const token = tokenFrom(start.body.url);
    const opts = await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200);
    await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name, response: key.create(opts.body.options) }).expect(201);
    return key;
  }

  describe('adding a passkey', () => {
    let admin: TestUser;
    let access: string;
    beforeAll(async () => {
      admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      access = (await login(ctx, admin)).accessToken;
    });

    it('needs two-factor on and a current authenticator code', async () => {
      const plain = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
      const t = (await login(ctx, plain)).accessToken;
      expect((await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(t)).send({ code: '123456' }).expect(400)).body.error.code).toBe('MFA_NOT_ENABLED');
      expect((await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: '000000' }).expect(400)).body.error.code).toBe('MFA_CODE_INVALID');
      await ctx.http().post(`${API}/auth/passkeys/register/start`).send({ code: '123456' }).expect(401);
    });

    it('gives a one-time website link whose options are for this site', async () => {
      const start = await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: await code(admin) }).expect(201);
      expect(start.body.url.startsWith(`${ORIGIN}/passkey?token=`)).toBe(true);
      const token = tokenFrom(start.body.url);
      // Only the website may use the link.
      expect((await ctx.http().post(`${API}/auth/passkeys/link/options`).send({ token }).expect(403)).body.error.code).toBe('ORIGIN_NOT_ALLOWED');
      await ctx.http().post(`${API}/auth/passkeys/link/options`).set('Origin', 'https://evil.example').send({ token }).expect(403);
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200)).body;
      expect(opts).toMatchObject({ kind: 'register', email: admin.email, options: { rp: { id: RP_ID, name: 'Lumio HMS' }, attestation: 'none' } });
      expect(opts.options.authenticatorSelection.userVerification).toBe('required');
      // The link token is stored only as a hash.
      const row = await ctx.prisma.passkeyChallenge.findFirstOrThrow({ where: { userId: admin.id, ceremony: 'REGISTER' }, orderBy: { createdAt: 'desc' } });
      expect(row.linkTokenHash).not.toContain(token);
    });

    it('saves the passkey, audits it, and the link cannot be used twice', async () => {
      const key = new SoftPasskey(RP_ID, ORIGIN);
      const start = await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: await code(admin) }).expect(201);
      const token = tokenFrom(start.body.url);
      const opts = await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200);
      const saved = await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name: 'Office YubiKey', response: key.create(opts.body.options) }).expect(201);
      expect(saved.body.name).toBe('Office YubiKey');
      const again = await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name: 'x', response: key.create(opts.body.options) }).expect(400);
      expect(again.body.error.code).toBe('PASSKEY_LINK_INVALID');
      const list = (await ctx.http().get(`${API}/auth/passkeys`).set(bearer(access)).expect(200)).body;
      expect(list).toEqual([expect.objectContaining({ name: 'Office YubiKey', deviceType: 'singleDevice', backedUp: false })]);
      expect(list[0].publicKey).toBeUndefined();
      expect(await ctx.prisma.auditLog.count({ where: { action: 'auth.passkey_added', actorUserId: admin.id } })).toBe(1);
    });

    it('refuses a passkey made for another site or with a wrong challenge', async () => {
      const start = await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: await code(admin) }).expect(201);
      const token = tokenFrom(start.body.url);
      const opts = await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200);
      const key = new SoftPasskey(RP_ID, ORIGIN);
      await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name: 'Phishing', response: key.create(opts.body.options, { origin: 'https://lumio-hms.evil.example' }) }).expect(400);
      await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name: 'Wrong', response: key.create({ challenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }) }).expect(400);
      const otherSite = new SoftPasskey('evil.example', ORIGIN);
      await web(ctx.http().post(`${API}/auth/passkeys/link/register`)).send({ token, name: 'Other RP', response: otherSite.create(opts.body.options) }).expect(400);
    });

    it('expired links do nothing', async () => {
      const start = await ctx.http().post(`${API}/auth/passkeys/register/start`).set(bearer(access)).send({ code: await code(admin) }).expect(201);
      const token = tokenFrom(start.body.url);
      await ctx.prisma.passkeyChallenge.updateMany({ where: { userId: admin.id, usedAt: null }, data: { expiresAt: new Date(Date.now() + 1) } });
      await new Promise((r) => setTimeout(r, 5));
      expect((await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(400)).body.error.code).toBe('PASSKEY_LINK_INVALID');
    });
  });

  describe('website sign-in with a passkey', () => {
    let admin: TestUser;
    let key: SoftPasskey;
    beforeAll(async () => {
      admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      key = await addPasskey(admin, (await login(ctx, admin)).accessToken);
    });

    it('the password step says a passkey can be used', async () => {
      expect((await password(admin)).body).toMatchObject({ mfaRequired: true, passkeyAvailable: true });
    });

    it('signs in with the passkey instead of a code', async () => {
      const { challengeToken } = (await password(admin)).body;
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/sign-in/options`)).send({ challengeToken }).expect(200)).body;
      expect(opts.rpId).toBe(RP_ID);
      expect(opts.allowCredentials.map((c: { id: string }) => c.id)).toEqual([key.id]);
      const res = await web(ctx.http().post(`${API}/auth/passkeys/sign-in/verify`)).send({ challengeToken, response: key.get(opts) }).expect(200);
      expect(res.body.accessToken).toEqual(expect.any(String));
      const me = await ctx.http().get(`${API}/auth/me`).set(bearer(res.body.accessToken)).expect(200);
      expect(me.body.id).toBe(admin.id);
      const cred = await ctx.prisma.passkeyCredential.findFirstOrThrow({ where: { userId: admin.id } });
      expect(Number(cred.counter)).toBe(key.counter);
      expect(cred.lastUsedAt).not.toBeNull();
      expect(await ctx.prisma.loginAudit.count({ where: { userId: admin.id, outcome: 'MFA_SUCCESS' } })).toBeGreaterThan(0);
    });

    it('a signed answer works once', async () => {
      const { challengeToken } = (await password(admin)).body;
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/sign-in/options`)).send({ challengeToken }).expect(200)).body;
      const answer = key.get(opts);
      await web(ctx.http().post(`${API}/auth/passkeys/sign-in/verify`)).send({ challengeToken, response: answer }).expect(200);
      expect((await web(ctx.http().post(`${API}/auth/passkeys/sign-in/verify`)).send({ challengeToken, response: answer }).expect(401)).body.error.code).toBe('MFA_CODE_INVALID');
    });

    it('refuses wrong site, no user verification, a cloned key (old counter) and another account', async () => {
      const attempt = async (make: (o: { challenge: string }) => unknown, token?: string) => {
        // Each bad attempt counts towards the lock (tested below); clear it between cases.
        await ctx.prisma.user.update({ where: { id: admin.id }, data: { failedLoginCount: 0, lockedUntil: null } });
        const challengeToken = token ?? (await password(admin)).body.challengeToken;
        const opts = (await web(ctx.http().post(`${API}/auth/passkeys/sign-in/options`)).send({ challengeToken }).expect(200)).body;
        return web(ctx.http().post(`${API}/auth/passkeys/sign-in/verify`)).send({ challengeToken, response: make(opts) });
      };
      expect((await attempt((o) => key.get(o, { origin: 'https://evil.example' }))).status).toBe(401);
      expect((await attempt((o) => key.get(o, { userVerified: false }))).status).toBe(401);
      // A clone replays the counter the server already has.
      key.counter = Number((await ctx.prisma.passkeyCredential.findFirstOrThrow({ where: { userId: admin.id } })).counter);
      expect((await attempt((o) => key.get(o, { keepCounter: true }))).status).toBe(401);
      // Someone else's passkey cannot finish this account's sign-in.
      const other = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const otherKey = await addPasskey(other, (await login(ctx, other)).accessToken);
      expect((await attempt((o) => otherKey.get(o))).status).toBe(401);
      // The real one still works afterwards.
      expect((await attempt((o) => key.get(o))).status).toBe(200);
      await ctx.prisma.user.update({ where: { id: admin.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    });

    it('failed passkey attempts count towards the account lock', async () => {
      await ctx.prisma.user.update({ where: { id: admin.id }, data: { failedLoginCount: 0 } });
      const { challengeToken } = (await password(admin)).body;
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/sign-in/options`)).send({ challengeToken }).expect(200)).body;
      await web(ctx.http().post(`${API}/auth/passkeys/sign-in/verify`)).send({ challengeToken, response: key.get(opts, { origin: 'https://evil.example' }) }).expect(401);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).failedLoginCount).toBe(1);
      await ctx.prisma.user.update({ where: { id: admin.id }, data: { failedLoginCount: 0 } });
    });

    it('only the website may ask for sign-in options', async () => {
      const { challengeToken } = (await password(admin)).body;
      await ctx.http().post(`${API}/auth/passkeys/sign-in/options`).send({ challengeToken }).expect(403);
    });
  });

  describe('hospital app sign-in, approved in the browser', () => {
    let admin: TestUser;
    let key: SoftPasskey;
    beforeAll(async () => {
      admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      key = await addPasskey(admin, (await login(ctx, admin)).accessToken);
    });

    it('the app waits, the browser approves with the passkey, the app gets the session', async () => {
      const { challengeToken } = (await password(admin)).body;
      const start = (await ctx.http().post(`${API}/auth/passkeys/app-sign-in/start`).send({ challengeToken }).expect(201)).body;
      expect(start.userCode).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
      const poll = (secret = start.pollSecret) => ctx.http().post(`${API}/auth/passkeys/app-sign-in/complete`).send({ requestId: start.requestId, pollSecret: secret });
      expect((await poll().expect(200)).body).toEqual({ pending: true });

      const token = tokenFrom(start.url);
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200)).body;
      expect(opts).toMatchObject({ kind: 'approve', userCode: start.userCode, email: admin.email });
      // The browser gets no session, only "approved".
      const approved = await web(ctx.http().post(`${API}/auth/passkeys/link/approve`)).send({ token, response: key.get(opts.options) }).expect(200);
      expect(approved.body).toEqual({ approved: true });

      expect((await poll('x'.repeat(43)).expect(401)).body.error.code).toBe('MFA_CHALLENGE_INVALID');
      const done = (await poll().expect(200)).body;
      expect(done.accessToken).toEqual(expect.any(String));
      expect((await ctx.http().get(`${API}/auth/me`).set(bearer(done.accessToken)).expect(200)).body.id).toBe(admin.id);
      // Collected once only.
      await poll().expect(401);
      await web(ctx.http().post(`${API}/auth/passkeys/link/approve`)).send({ token, response: key.get(opts.options) }).expect(400);
    });

    it('a bad passkey answer does not approve', async () => {
      const { challengeToken } = (await password(admin)).body;
      const start = (await ctx.http().post(`${API}/auth/passkeys/app-sign-in/start`).send({ challengeToken }).expect(201)).body;
      const token = tokenFrom(start.url);
      const opts = (await web(ctx.http().post(`${API}/auth/passkeys/link/options`)).send({ token }).expect(200)).body;
      await web(ctx.http().post(`${API}/auth/passkeys/link/approve`)).send({ token, response: key.get(opts.options, { origin: 'https://evil.example' }) }).expect(400);
      expect((await ctx.http().post(`${API}/auth/passkeys/app-sign-in/complete`).send({ requestId: start.requestId, pollSecret: start.pollSecret }).expect(200)).body).toEqual({ pending: true });
    });

    it('needs a valid password step and a passkey on the account', async () => {
      await ctx.http().post(`${API}/auth/passkeys/app-sign-in/start`).send({ challengeToken: 'x'.repeat(40) }).expect(401);
      const none = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const { challengeToken } = (await password(none)).body;
      expect((await password(none)).body.passkeyAvailable).toBeUndefined();
      expect((await ctx.http().post(`${API}/auth/passkeys/app-sign-in/start`).send({ challengeToken }).expect(400)).body.error.code).toBe('PASSKEY_NONE');
    });
  });

  describe('removing passkeys', () => {
    it('the owner can remove one; others cannot', async () => {
      const admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const access = (await login(ctx, admin)).accessToken;
      await addPasskey(admin, access);
      const [pk] = (await ctx.http().get(`${API}/auth/passkeys`).set(bearer(access)).expect(200)).body;
      const other = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      await ctx.http().delete(`${API}/auth/passkeys/${pk.id}`).set(bearer((await login(ctx, other)).accessToken)).expect(404);
      await ctx.http().delete(`${API}/auth/passkeys/${pk.id}`).set(bearer(access)).expect(204);
      expect((await password(admin)).body.passkeyAvailable).toBeUndefined();
      expect(await ctx.prisma.auditLog.count({ where: { action: 'auth.passkey_removed', actorUserId: admin.id } })).toBe(1);
    });

    it('an administrator two-factor reset (lost device) removes passkeys too', async () => {
      const hadmin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const nurse = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['NURSE'] }], mfa: true });
      await addPasskey(nurse, (await login(ctx, nurse)).accessToken);
      const staff = await ctx.prisma.staff.findFirstOrThrow({ where: { userId: nurse.id } });
      await ctx.http().post(`${API}/hospitals/${hospitalId}/staff/${staff.id}/mfa-reset`).set(bearer((await login(ctx, hadmin)).accessToken)).send({ reason: 'Lost laptop; identity checked in person' }).expect(204);
      expect(await ctx.prisma.passkeyCredential.count({ where: { userId: nurse.id } })).toBe(0);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa_reset', entityId: nurse.id } });
      expect(audit.metadata).toMatchObject({ passkeysRemoved: 1 });
    });
  });

  it('a used challenge cannot be reset to unused in the database', async () => {
    const row = await ctx.prisma.passkeyChallenge.findFirstOrThrow({ where: { usedAt: { not: null } } });
    await expect(ctx.prisma.passkeyChallenge.update({ where: { id: row.id }, data: { usedAt: null } })).rejects.toThrow(/cannot be reused/);
    await expect(ctx.prisma.passkeyChallenge.update({ where: { id: row.id }, data: { challenge: 'other' } })).rejects.toThrow();
  });
});
