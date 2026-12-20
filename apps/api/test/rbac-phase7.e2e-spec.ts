import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 7 notification, live-update and AI receptionist endpoint × every hospital-scoped role, derived
 * from packages/permissions (the source of truth). A role without the permission must get 403;
 * a role with it must get past the guard (any status other than 401/403).
 */
const HOSPITAL_ROLES = SYSTEM_ROLES.filter((r) => r.scope === 'HOSPITAL').map((r) => r.code);
const ZERO = '00000000-0000-4000-8000-000000000000';

interface Route {
  name: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: (c: Clinic) => string;
  permission: string;
  /** Checked in the service after the guard: the role also needs one of these. */
  anyOf?: string[];
  body?: Record<string, unknown>;
  query?: () => Record<string, string>;
}

const h = (c: Clinic) => `/hospitals/${c.hospA.id}`;
const V = (c: Clinic) => `${h(c)}/voice`;

const ROUTES: Route[] = [
  { name: 'delivery log', method: 'get', path: (c) => `${h(c)}/notifications/deliveries`, permission: 'notification.manage' },
  { name: 'retry delivery', method: 'post', path: (c) => `${h(c)}/notifications/deliveries/${ZERO}/retry`, permission: 'notification.manage' },
  { name: 'templates', method: 'get', path: (c) => `${h(c)}/notifications/templates`, permission: 'notification.manage' },
  { name: 'save template', method: 'put', path: (c) => `${h(c)}/notifications/templates`, permission: 'notification.manage', body: { eventType: 'appointment.created', channel: 'PORTAL', body: 'Matrix {{date}}' } },
  { name: 'remove template', method: 'delete', path: (c) => `${h(c)}/notifications/templates/${ZERO}`, permission: 'notification.manage' },
  { name: 'live events', method: 'get', path: (c) => `${h(c)}/live/events`, permission: 'hospital.read' },
  { name: 'voice config', method: 'get', path: (c) => `${V(c)}/config`, permission: 'voice_agent.manage' },
  { name: 'set voice config', method: 'put', path: (c) => `${V(c)}/config`, permission: 'voice_agent.manage', body: { greeting: 'Matrix greeting' } },
  { name: 'voice FAQs', method: 'get', path: (c) => `${V(c)}/faqs`, permission: 'voice_agent.manage' },
  { name: 'add voice FAQ', method: 'post', path: (c) => `${V(c)}/faqs`, permission: 'voice_agent.manage', body: { question: 'Matrix question?', answer: 'Matrix answer.' } },
  { name: 'edit voice FAQ', method: 'patch', path: (c) => `${V(c)}/faqs/${ZERO}`, permission: 'voice_agent.manage', body: { isActive: false } },
  { name: 'voice calls', method: 'get', path: (c) => `${V(c)}/calls`, permission: 'voice_agent.calls.read' },
  { name: 'voice call', method: 'get', path: (c) => `${V(c)}/calls/${ZERO}`, permission: 'voice_agent.calls.read' },
  { name: 'voice analytics', method: 'get', path: (c) => `${V(c)}/analytics`, permission: 'voice_agent.calls.read' },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    const perms = def.permissions as readonly string[];
    return [route.name, role, perms.includes(route.permission) && (!route.anyOf || route.anyOf.some((p) => perms.includes(p))), route] as const;
  }),
);

describe('Phase 7 authorization matrix (e2e)', () => {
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
    outsider = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN', 'RECEPTIONIST'] }], mfa: true }));
  }, 120_000);
  afterAll(() => ctx.close());

  const call = (route: Route, auth: Record<string, string> | null) => {
    let req = ctx.http()[route.method](`${API}${route.path(c)}`);
    if (auth) req = req.set(auth);
    if (route.query) req = req.query(route.query());
    return route.body ? req.send(route.body) : req;
  };

  it.each(MATRIX)('%s as %s (allowed: %s)', async (_name, role, allowed, route) => {
    const res = await call(route, actors.get(role)!.auth());
    if (allowed) expect([401, 403]).not.toContain(res.status);
    else expect(res.status).toBe(403);
  });

  it.each(ROUTES.map((r) => [r.name, r] as const))('%s needs a sign-in', async (_n, route) => {
    expect((await call(route, null)).status).toBe(401);
  });

  it.each(ROUTES.map((r) => [r.name, r] as const))('%s is denied to staff of another hospital', async (_n, route) => {
    expect((await call(route, outsider.auth())).status).toBe(403);
  });
});
