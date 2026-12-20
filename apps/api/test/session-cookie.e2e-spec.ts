import { totp } from '../src/common/crypto/totp';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createOrgWithHospitals, createUser, TEST_PASSWORD, type TestUser } from './helpers/factory';

/** Patient website sessions: refresh token in an HttpOnly cookie, never in the page. */
describe('Website cookie sessions (e2e)', () => {
  let ctx: TestContext;
  let hospitalId: string;
  const ORIGIN = new URL(process.env.PUBLIC_PORTAL_URL!).origin;
  const COOKIE_MODE = { 'X-Lumio-Session': 'cookie' };

  beforeAll(async () => {
    ctx = await createTestApp();
    hospitalId = (await createOrgWithHospitals(ctx.prisma, 1)).hospitals[0]!.id;
  });
  afterAll(() => ctx.close());

  const user = () => createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }] });
  const cookieOf = (res: { headers: Record<string, unknown> }) => {
    const raw = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) => c.startsWith('lumio_rt='));
    return raw;
  };
  const valueOf = (setCookie: string | undefined) => setCookie?.split(';')[0]!.slice('lumio_rt='.length);
  const signIn = async (u: TestUser) => {
    const res = await ctx.http().post(`${API}/auth/login`).set(COOKIE_MODE).send({ email: u.email, password: TEST_PASSWORD }).expect(200);
    return { res, cookie: valueOf(cookieOf(res))! };
  };
  const refresh = (cookie: string | null, headers: Record<string, string> = { ...COOKIE_MODE, Origin: ORIGIN }) => {
    const r = ctx.http().post(`${API}/auth/refresh`).set(headers);
    if (cookie !== null) r.set('Cookie', `other=1; lumio_rt=${cookie}`);
    return r.send({});
  };

  it('puts the refresh token in an HttpOnly, SameSite=Strict cookie scoped to /api/v1/auth, not in the body', async () => {
    const { res } = await signIn(await user());
    const set = cookieOf(res)!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    expect(set).toMatch(/Path=\/api\/v1\/auth/);
    expect(set).toMatch(/Max-Age=\d+/);
    expect(set).not.toMatch(/Domain=/i);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.refreshToken).toBeUndefined();
    expect(res.body.sessionCookie).toBe(true);
  });

  it('keeps the app behaviour (token in the body, no cookie) without the header', async () => {
    const u = await user();
    const res = await ctx.http().post(`${API}/auth/login`).send({ email: u.email, password: TEST_PASSWORD }).expect(200);
    expect(res.body.refreshToken).toBeTruthy();
    expect(cookieOf(res)).toBeUndefined();
    const r = await ctx.http().post(`${API}/auth/refresh`).send({ refreshToken: res.body.refreshToken }).expect(200);
    expect(r.body.refreshToken).toBeTruthy();
  });

  it('refreshes from the cookie, rotating it each time', async () => {
    const { cookie } = await signIn(await user());
    const r1 = await refresh(cookie).expect(200);
    const c2 = valueOf(cookieOf(r1))!;
    expect(c2).toBeTruthy();
    expect(c2).not.toBe(cookie);
    expect(r1.body.refreshToken).toBeUndefined();
    await ctx.http().get(`${API}/auth/me`).set('Authorization', `Bearer ${r1.body.accessToken}`).expect(200);
    await refresh(c2).expect(200);
  });

  it('treats a reused cookie as theft: the whole session ends and the cookie is cleared', async () => {
    const u = await user();
    const { cookie } = await signIn(u);
    const r1 = await refresh(cookie).expect(200);
    const reused = await refresh(cookie).expect(401);
    expect(cookieOf(reused)).toMatch(/lumio_rt=;|Expires=Thu, 01 Jan 1970/);
    await refresh(valueOf(cookieOf(r1))!).expect(401);
    await ctx.http().get(`${API}/auth/me`).set('Authorization', `Bearer ${r1.body.accessToken}`).expect(401);
  });

  it.each([
    ['another site', { ...COOKIE_MODE, Origin: 'https://evil.example' }],
    ['no Origin header', { ...COOKIE_MODE }],
    ['an allowed app origin', { ...COOKIE_MODE, Origin: 'http://portal.test.other' }],
  ])('refuses a cookie refresh from %s', async (_l, headers) => {
    const { cookie } = await signIn(await user());
    const res = await refresh(cookie, headers as Record<string, string>).expect(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    await refresh(cookie).expect(200); // the cookie was not used up
  });

  it('ignores the cookie unless the request opts in with the header (so a plain form post cannot use it)', async () => {
    const { cookie } = await signIn(await user());
    const res = await ctx.http().post(`${API}/auth/refresh`).set('Cookie', `lumio_rt=${cookie}`).set('Origin', ORIGIN).send({}).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    await refresh(cookie).expect(200);
  });

  it('answers 401 with no cookie or a malformed one', async () => {
    await refresh(null).expect(401);
    await refresh('bad value; with spaces').expect(401);
    await refresh('x'.repeat(30)).expect(401);
  });

  it('sign-out clears the cookie and ends the session', async () => {
    const { res, cookie } = await signIn(await user());
    const out = await ctx.http().post(`${API}/auth/logout`).set(COOKIE_MODE).set('Authorization', `Bearer ${res.body.accessToken}`).send({}).expect(204);
    expect(cookieOf(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cookieOf(out)).toMatch(/Path=\/api\/v1\/auth/);
    await refresh(cookie).expect(401);
  });

  it('sign-out everywhere clears the cookie too', async () => {
    const { res, cookie } = await signIn(await user());
    const out = await ctx.http().post(`${API}/auth/logout-all`).set(COOKIE_MODE).set('Authorization', `Bearer ${res.body.accessToken}`).send({}).expect(200);
    expect(cookieOf(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    await refresh(cookie).expect(401);
  });

  it('the two-factor step sets the cookie as well', async () => {
    const u = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['RECEPTIONIST'] }], mfa: true });
    const step1 = await ctx.http().post(`${API}/auth/login`).set(COOKIE_MODE).send({ email: u.email, password: TEST_PASSWORD }).expect(200);
    expect(cookieOf(step1)).toBeUndefined();
    const step2 = await ctx.http().post(`${API}/auth/mfa/verify`).set(COOKIE_MODE).send({ challengeToken: step1.body.challengeToken, code: totp(u.totpSecret!) }).expect(200);
    expect(cookieOf(step2)).toMatch(/HttpOnly/);
    expect(step2.body.refreshToken).toBeUndefined();
  });

  it('a disabled account cannot refresh from its cookie', async () => {
    const u = await user();
    const { cookie } = await signIn(u);
    await ctx.prisma.user.update({ where: { id: u.id }, data: { status: 'DISABLED' } });
    await refresh(cookie).expect(401);
  });

  it('lets allowed origins send the session header in a CORS preflight, and nobody else', async () => {
    const ok = await ctx.http().options(`${API}/auth/refresh`).set('Origin', 'http://portal.test').set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'x-lumio-session,content-type');
    expect(String(ok.headers['access-control-allow-headers']).toLowerCase()).toContain('x-lumio-session');
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    const bad = await ctx.http().options(`${API}/auth/refresh`).set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'x-lumio-session');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
