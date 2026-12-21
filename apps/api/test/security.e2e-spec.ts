import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';
import { ACCESS_RULE, IS_PUBLIC, type AccessRule } from '../src/common/auth/decorators';
import { normalizeName } from '../src/patients/duplicates';

/**
 * Phase 9 hardening: every route declares who may call it, the public surface is exactly what we
 * intend, and the HTTP layer behaves safely for hostile input.
 */
interface RouteInfo { method: string; path: string; isPublic: boolean; rule?: AccessRule; guarded: boolean }

/** Every controller route in the running application, with its access metadata. */
function inventory(ctx: TestContext): RouteInfo[] {
  const out: RouteInfo[] = [];
  for (const mod of ctx.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const ctrl = wrapper.metatype as (new (...a: never[]) => unknown) | undefined;
      if (!ctrl || !wrapper.instance) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
      const proto = Object.getPrototypeOf(wrapper.instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler);
        const m = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (sub === undefined || m === undefined) continue;
        const path = `/${[base, String(sub)].filter((x) => x && x !== '/').join('/')}`.replace(/\/+/g, '/');
        const isPublic = Boolean(Reflect.getMetadata(IS_PUBLIC, handler) ?? Reflect.getMetadata(IS_PUBLIC, ctrl));
        const rule = (Reflect.getMetadata(ACCESS_RULE, handler) ?? Reflect.getMetadata(ACCESS_RULE, ctrl)) as AccessRule | undefined;
        const guards = [...(Reflect.getMetadata('__guards__', handler) ?? []), ...(Reflect.getMetadata('__guards__', ctrl) ?? [])] as Array<{ name?: string }>;
        out.push({ method: RequestMethod[m], path, isPublic, rule, guarded: guards.length > 0 });
      }
    }
  }
  return out;
}

/** The intended public surface. Adding a public route means adding it here on purpose. */
const ABDM_GATEWAY_ROUTES = [
  // ABDM gateway callbacks: refused unless the gateway's signed token verifies (see abdm.e2e-spec).
  'POST /abdm/api/v3/consent/request/hip/notify',
  'POST /abdm/api/v3/hip/health-information/request',
  'POST /abdm/api/v3/hip/link/care-context/confirm',
  'POST /abdm/api/v3/hip/link/care-context/init',
  'POST /abdm/api/v3/hip/patient/care-context/discover',
  'POST /abdm/api/v3/hip/token/on-generate-token',
  'POST /abdm/api/v3/link/on_carecontext',
];
const PUBLIC_ROUTES = [
  ...ABDM_GATEWAY_ROUTES,
  'GET /directory/hospitals',
  'GET /directory/hospitals/:hospitalId/doctors',
  'GET /directory/hospitals/:hospitalId/doctors/:staffId/slots',
  'GET /health',
  'GET /health/ready',
  'POST /auth/login',
  'POST /auth/mfa/verify',
  // Passkeys: link routes need a one-time link token and the website's Origin; sign-in routes need
  // the password step's challenge token; the app poll needs a 256-bit secret.
  'POST /auth/passkeys/link/options',
  'POST /auth/passkeys/link/register',
  'POST /auth/passkeys/link/approve',
  'POST /auth/passkeys/sign-in/options',
  'POST /auth/passkeys/sign-in/verify',
  'POST /auth/passkeys/app-sign-in/start',
  'POST /auth/passkeys/app-sign-in/complete',
  // Razorpay webhook: refused unless X-Razorpay-Signature matches the exact body.
  'POST /payments/razorpay/webhook',
  'POST /auth/password/forgot',
  'POST /auth/password/reset',
  'POST /auth/refresh',
  'POST /auth/register',
  'POST /auth/verify-email',
];

describe('Security hardening (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let routes: RouteInfo[];

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    routes = inventory(ctx);
  });
  afterAll(() => ctx.close());

  describe('route inventory', () => {
    it('finds the application routes', () => {
      expect(routes.length).toBeGreaterThan(200);
    });

    it('every route declares an access rule or is deliberately public', () => {
      const missing = routes.filter((r) => !r.isPublic && !r.rule).map((r) => `${r.method} ${r.path}`);
      expect(missing).toEqual([]);
    });

    it('the public surface is exactly the approved list (voice bridge routes carry their own token guard)', () => {
      const pub = routes.filter((r) => r.isPublic);
      const bridge = pub.filter((r) => r.path.startsWith('/voice/bridge'));
      expect(bridge.length).toBeGreaterThan(5);
      expect(bridge.every((r) => r.guarded)).toBe(true);
      expect(pub.filter((r) => !r.path.startsWith('/voice/bridge')).map((r) => `${r.method} ${r.path}`).sort()).toEqual([...PUBLIC_ROUTES].sort());
    });

    it('ABDM gateway routes store nothing without the gateway\'s token', async () => {
      const before = await ctx.prisma.abdmInboundMessage.count();
      for (const r of ABDM_GATEWAY_ROUTES) {
        const path = r.split(' ')[1]!;
        const res = await ctx.http().post(`${API}${path}`).set({ 'REQUEST-ID': `probe-${path}` }).send({ transactionId: 'x' });
        expect([401, 503]).toContain(res.status);
      }
      expect(await ctx.prisma.abdmInboundMessage.count()).toBe(before);
    });

    it('hospital-scoped rules are only used on routes that carry :hospitalId', () => {
      const bad = routes.filter((r) => r.rule?.kind === 'hospital' && !r.path.includes(':hospitalId')).map((r) => `${r.method} ${r.path}`);
      expect(bad).toEqual([]);
    });

    it('patient self-service routes live under /patients/me', () => {
      const self = routes.filter((r) => r.rule?.kind === 'self');
      expect(self.length).toBeGreaterThan(10);
      expect(self.filter((r) => !r.path.startsWith('/patients/me')).map((r) => `${r.method} ${r.path}`)).toEqual([]);
    });

    it('platform rules are used only for platform routes and hospital status', () => {
      const bad = routes.filter((r) => r.rule?.kind === 'platform' && !r.path.startsWith('/platform') && r.path !== '/hospitals/:hospitalId/status' && !r.path.startsWith('/organizations')).map((r) => `${r.method} ${r.path}`);
      expect(bad).toEqual([]);
    });

    it('every hospital, platform and self rule names at least one permission', () => {
      const bare = routes.filter((r) => r.rule && r.rule.kind !== 'authenticated' && (!('permissions' in r.rule) || r.rule.permissions.length === 0)).map((r) => `${r.method} ${r.path}`);
      expect(bare).toEqual([]);
    });
  });

  describe('HTTP headers and CORS', () => {
    it('sends protective headers and no framework fingerprint', async () => {
      const res = await ctx.http().get(`${API}/health`).expect(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cross-origin-resource-policy']).toBe('same-site');
    });

    it('allows only listed origins', async () => {
      const ok = await ctx.http().get(`${API}/health`).set('Origin', 'http://portal.test');
      expect(ok.headers['access-control-allow-origin']).toBe('http://portal.test');
      const bad = await ctx.http().get(`${API}/health`).set('Origin', 'https://evil.example');
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
      const pre = await ctx.http().options(`${API}/auth/login`).set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
      expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('echoes a safe request id and replaces an unsafe one', async () => {
      const safe = await ctx.http().get(`${API}/health`).set('X-Request-Id', 'abc12345-trace');
      expect(safe.headers['x-request-id']).toBe('abc12345-trace');
      const unsafe = await ctx.http().get(`${API}/health`).set('X-Request-Id', '<script>alert(1)</script>');
      expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  describe('hostile input', () => {
    let admin: Actor;
    beforeAll(() => { admin = c.admin; });

    it('answers unknown routes with the error envelope', async () => {
      const res = await ctx.http().get(`${API}/does-not-exist`).expect(404);
      expect(res.body.error).toMatchObject({ statusCode: 404, requestId: expect.any(String) });
    });

    it('rejects malformed JSON without leaking internals', async () => {
      const res = await ctx.http().post(`${API}/auth/login`).set('Content-Type', 'application/json').send('{"email": "x", ').expect(400);
      expect(JSON.stringify(res.body)).not.toMatch(/stack|node_modules|SyntaxError at/i);
      expect(res.body.error.statusCode).toBe(400);
      expect(res.body.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.headers['x-request-id']).toBe(res.body.error.requestId);
      expect(await ctx.prisma.systemError.count({ where: { requestId: res.body.error.requestId } })).toBe(0);
    });

    it('refuses oversized request bodies', async () => {
      const res = await ctx.http().post(`${API}/auth/login`).set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(2_000_000) }));
      expect(res.status).toBe(413);
      expect(res.body.error).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(await ctx.prisma.systemError.count({ where: { requestId: res.body.error.requestId } })).toBe(0);
    });

    it.each([
      ['a quote and SQL comment', "' OR 1=1 --"],
      ['a LIKE wildcard flood', '%%%%%%%%'],
      ['a NUL byte', 'abc\u0000def'],
      ['very long text', 'k'.repeat(5000)],
    ])('treats %s in patient search as plain text', async (_l, q) => {
      // Hostile text must behave exactly like searching for its plain words: no extra rows, no 500.
      const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).query({ q }).set(c.reception.auth());
      expect([200, 400]).toContain(res.status);
      if (res.status !== 200) return;
      const plain = normalizeName(q).slice(0, 100);
      const ref = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).query({ q: plain }).set(c.reception.auth());
      const ids = (b: { items?: Array<{ id: string }> } | Array<{ id: string }>) => (Array.isArray(b) ? b : (b.items ?? [])).map((x) => x.id).sort();
      expect(ids(res.body)).toEqual(ref.status === 200 ? ids(ref.body) : []);
    });

    it.each(['not-a-uuid', '1 OR 1=1', '../../etc/passwd', '00000000-0000-0000-0000-000000000000'])('answers a malformed id %s with 400/403/404, never 500', async (bad) => {
      const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients/${encodeURIComponent(bad)}`).set(c.reception.auth());
      expect([400, 403, 404]).toContain(res.status);
      const h = await ctx.http().get(`${API}/hospitals/${encodeURIComponent(bad)}/patients`).set(c.reception.auth());
      expect([400, 403, 404]).toContain(h.status);
    });

    it('ignores fields a client must not set (mass assignment)', async () => {
      const res = await ctx.http().patch(`${API}/hospitals/${c.hospA.id}/settings`).set(admin.auth()).send({ city: 'Salem', status: 'SUSPENDED', id: c.hospB.id, organizationId: c.hospB.organizationId, code: 'HACKED' }).expect(200);
      expect(res.body).toMatchObject({ id: c.hospA.id, city: 'Salem', status: 'ACTIVE' });
      expect(res.body.code).not.toBe('HACKED');
    });

    it('does not let a patient choose their own global patient id at registration', async () => {
      const res = await ctx.http().post(`${API}/auth/register`).send({ fullName: 'Security Test', dateOfBirth: '1990-02-02', email: `sec-${Date.now()}@lumio.test`, phone: `+91 98${String(Date.now()).slice(-8)}`, password: 'patient-password-123', acceptTerms: true, globalPatientId: 'LUM-P-999999', userType: 'PLATFORM' }).expect(201);
      const user = await ctx.prisma.user.findFirstOrThrow({ where: { email: res.body.email ?? undefined, userType: 'PATIENT' }, orderBy: { createdAt: 'desc' }, include: { portalAccounts: { include: { patient: true } } } }).catch(() => null);
      if (user) {
        expect(user.userType).toBe('PATIENT');
        expect(user.portalAccounts[0]?.patient.globalPatientId).not.toBe('LUM-P-999999');
      }
      expect(await ctx.prisma.patient.count({ where: { globalPatientId: 'LUM-P-999999' } })).toBe(0);
    });
  });

  describe('tokens', () => {
    const tamper = (t: string) => {
      const [h, p, s] = t.split('.');
      const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
      payload.sub = '00000000-0000-4000-8000-000000000000';
      return `${h}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${s}`;
    };

    it('rejects a token whose payload was edited', async () => {
      await ctx.http().get(`${API}/auth/me`).set('Authorization', `Bearer ${tamper(c.reception.token)}`).expect(401);
    });
    it('rejects an unsigned token (alg none)', async () => {
      const payload = JSON.parse(Buffer.from(c.reception.token.split('.')[1]!, 'base64url').toString());
      const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.`;
      await ctx.http().get(`${API}/auth/me`).set('Authorization', `Bearer ${none}`).expect(401);
    });
    it.each(['', 'Bearer', 'Bearer ', 'Basic dXNlcjpwYXNz', 'Bearer a.b.c'])('rejects the header %j', async (h) => {
      await ctx.http().get(`${API}/auth/me`).set('Authorization', h).expect(401);
    });
    it('stops a token as soon as its session is signed out', async () => {
      const a = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] }));
      await ctx.http().get(`${API}/auth/me`).set(a.auth()).expect(200);
      await ctx.http().post(`${API}/auth/logout`).set(a.auth()).send({}).expect((r) => expect([200, 204]).toContain(r.status));
      await ctx.http().get(`${API}/auth/me`).set(a.auth()).expect(401);
    });
    it('stops a disabled staff account at once', async () => {
      const a = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] }));
      await ctx.prisma.user.update({ where: { id: a.user.id }, data: { status: 'DISABLED' } });
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).set(a.auth()).expect((r) => expect([401, 403]).toContain(r.status));
    });
  });

  describe('data minimisation', () => {
    it('never returns password hashes, MFA secrets or token hashes', async () => {
      const p = await createPatient(ctx.prisma);
      const bodies = await Promise.all([
        ctx.http().get(`${API}/auth/me`).set(c.admin.auth()),
        ctx.http().get(`${API}/hospitals/${c.hospA.id}/staff`).set(c.admin.auth()),
        ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients/${p.id}`).set(c.reception.auth()),
      ]);
      for (const b of bodies) {
        const text = JSON.stringify(b.body);
        expect(text).not.toMatch(/passwordHash|secretEncrypted|tokenHash|refreshTokenHash|\$argon2/);
      }
    });
  });
});

describe('Rate limiting (e2e)', () => {
  let ctx: TestContext;
  const saved = { auth: process.env.THROTTLE_AUTH_PER_MINUTE };
  beforeAll(async () => {
    process.env.THROTTLE_AUTH_PER_MINUTE = '3';
    ctx = await createTestApp();
  });
  afterAll(async () => {
    process.env.THROTTLE_AUTH_PER_MINUTE = saved.auth;
    await ctx.close();
  });

  it('slows down repeated sign-in attempts from one address', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await ctx.http().post(`${API}/auth/login`).send({ email: 'nobody@lumio.test', password: 'wrong-password-1' })).status);
    }
    expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(3)).toContain(429);
    const last = await ctx.http().post(`${API}/auth/login`).send({ email: 'nobody@lumio.test', password: 'wrong-password-1' });
    expect(last.body.error).toMatchObject({ code: 'RATE_LIMITED', statusCode: 429 });
  });

  it('does not rate-limit health checks', async () => {
    for (let i = 0; i < 10; i++) await ctx.http().get(`${API}/health`).expect(200);
  });
});
