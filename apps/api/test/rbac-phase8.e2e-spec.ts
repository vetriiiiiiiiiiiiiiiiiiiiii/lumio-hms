import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 8 endpoint × every hospital role and every platform role,
 * derived from packages/permissions. Without the permission → 403; with it → past the guard.
 */
const HOSPITAL_ROLES = SYSTEM_ROLES.filter((r) => r.scope === 'HOSPITAL').map((r) => r.code);
const PLATFORM_ROLES = SYSTEM_ROLES.filter((r) => r.scope === 'PLATFORM').map((r) => r.code);
const ZERO = '00000000-0000-4000-8000-000000000000';

interface Route {
  name: string;
  method: 'get' | 'post' | 'patch';
  path: (c: Clinic) => string;
  /** All of these are required. */
  permissions: string[];
  scope: 'HOSPITAL' | 'PLATFORM';
  body?: Record<string, unknown>;
}

const h = (c: Clinic) => `/hospitals/${c.hospA.id}`;

const ROUTES: Route[] = [
  { name: 'dashboard', method: 'get', path: (c) => `${h(c)}/reports/dashboard`, permissions: ['reports.read'], scope: 'HOSPITAL' },
  { name: 'staff activity', method: 'get', path: (c) => `${h(c)}/reports/staff-activity`, permissions: ['reports.read', 'audit.read'], scope: 'HOSPITAL' },
  { name: 'settings', method: 'get', path: (c) => `${h(c)}/settings`, permissions: ['hospital.read'], scope: 'HOSPITAL' },
  { name: 'change settings', method: 'patch', path: (c) => `${h(c)}/settings`, permissions: ['hospital.settings.manage'], scope: 'HOSPITAL', body: { documentFooter: 'Matrix footer' } },
  { name: 'support requests', method: 'get', path: (c) => `${h(c)}/support-access`, permissions: ['hospital.support_access.approve'], scope: 'HOSPITAL' },
  { name: 'approve support', method: 'post', path: (c) => `${h(c)}/support-access/${ZERO}/approve`, permissions: ['hospital.support_access.approve'], scope: 'HOSPITAL', body: {} },
  { name: 'reject support', method: 'post', path: (c) => `${h(c)}/support-access/${ZERO}/reject`, permissions: ['hospital.support_access.approve'], scope: 'HOSPITAL', body: { reason: 'Matrix test' } },
  { name: 'revoke support', method: 'post', path: (c) => `${h(c)}/support-access/${ZERO}/revoke`, permissions: ['hospital.support_access.approve'], scope: 'HOSPITAL', body: { reason: 'Matrix test' } },
  { name: 'platform overview', method: 'get', path: () => '/platform/overview', permissions: ['platform.system.read'], scope: 'PLATFORM' },
  { name: 'platform errors', method: 'get', path: () => '/platform/errors', permissions: ['platform.system.read'], scope: 'PLATFORM' },
  { name: 'email status', method: 'get', path: () => '/platform/email-test', permissions: ['platform.system.read'], scope: 'PLATFORM' },
  { name: 'send test email', method: 'post', path: () => '/platform/email-test', permissions: ['platform.system.read'], scope: 'PLATFORM', body: { to: 'matrix@example.com' } },
  { name: 'platform users', method: 'get', path: () => '/platform/users', permissions: ['platform.users.manage'], scope: 'PLATFORM' },
  { name: 'platform user status', method: 'patch', path: () => `/platform/users/${ZERO}/status`, permissions: ['platform.users.manage'], scope: 'PLATFORM', body: { status: 'DISABLED', reason: 'Matrix test' } },
  { name: 'my support requests', method: 'get', path: () => '/platform/support-access', permissions: ['platform.support_access.request'], scope: 'PLATFORM' },
  { name: 'support hospitals', method: 'get', path: () => '/platform/support-access/hospitals', permissions: ['platform.support_access.request'], scope: 'PLATFORM' },
  { name: 'request support', method: 'post', path: () => '/platform/support-access', permissions: ['platform.support_access.request'], scope: 'PLATFORM', body: { hospitalId: ZERO, reason: 'Matrix test request', permissions: ['staff.read'], durationMinutes: 30 } },
  { name: 'withdraw support', method: 'post', path: () => `/platform/support-access/${ZERO}/revoke`, permissions: ['platform.support_access.request'], scope: 'PLATFORM', body: { reason: 'Matrix test' } },
];

const holds = (role: string, route: Route) => {
  const perms = SYSTEM_ROLES.find((r) => r.code === role)!.permissions as readonly string[];
  return route.permissions.every((p) => perms.includes(p));
};
const MATRIX = ROUTES.flatMap((route) => [...HOSPITAL_ROLES, ...PLATFORM_ROLES].map((role) => [route.name, role, holds(role, route), route] as const));

describe('Phase 8 authorization matrix (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  const actors = new Map<string, Actor>();
  let outsider: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    for (const role of HOSPITAL_ROLES) {
      const privileged = SYSTEM_ROLES.find((r) => r.code === role)!.requiresMfa;
      actors.set(role, await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: [role] }], mfa: privileged })));
    }
    for (const role of PLATFORM_ROLES) {
      actors.set(role, await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: [role], mfa: true })));
    }
    outsider = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
  }, 120_000);
  afterAll(() => ctx.close());

  const call = (route: Route, auth: Record<string, string> | null) => {
    const req = ctx.http()[route.method](`${API}${route.path(c)}`);
    const r = auth ? req.set(auth) : req;
    return route.body ? r.send(route.body) : r;
  };

  it.each(MATRIX)('%s as %s (allowed: %s)', async (_name, role, allowed, route) => {
    const res = await call(route, actors.get(role)!.auth());
    if (allowed) expect([401, 403]).not.toContain(res.status);
    else expect(res.status).toBe(403);
  });

  it.each(ROUTES.map((r) => [r.name, r] as const))('%s needs a sign-in', async (_n, route) => {
    expect((await call(route, null)).status).toBe(401);
  });

  it.each(ROUTES.filter((r) => r.scope === 'HOSPITAL').map((r) => [r.name, r] as const))('%s is denied to staff of another hospital', async (_n, route) => {
    expect((await call(route, outsider.auth())).status).toBe(403);
  });
});
