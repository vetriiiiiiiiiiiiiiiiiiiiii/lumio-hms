import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, tomorrowLocal, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 2 hospital endpoint × every hospital-scoped role, derived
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
  body?: Record<string, unknown>;
  query?: () => Record<string, string>;
}

const ROUTES: Route[] = [
  { name: 'list doctors', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/doctors`, permission: 'appointment.read' },
  { name: 'doctor profile', method: 'put', path: (c) => `/hospitals/${c.hospA.id}/doctors/${ZERO}/profile`, permission: 'staff.manage', body: { specialization: 'Cardiology' } },
  { name: 'list schedules', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/doctors/${c.doctor.staffId}/schedules`, permission: 'appointment.read' },
  { name: 'add schedule', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/doctors/${ZERO}/schedules`, permission: 'schedule.manage', body: {} },
  { name: 'remove schedule', method: 'delete', path: (c) => `/hospitals/${c.hospA.id}/doctors/${ZERO}/schedules/${ZERO}`, permission: 'schedule.manage' },
  { name: 'list exceptions', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/doctors/${c.doctor.staffId}/exceptions`, permission: 'appointment.read' },
  { name: 'add exception', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/doctors/${ZERO}/exceptions`, permission: 'schedule.manage', body: {} },
  { name: 'remove exception', method: 'delete', path: (c) => `/hospitals/${c.hospA.id}/doctors/${ZERO}/exceptions/${ZERO}`, permission: 'schedule.manage' },
  { name: 'doctor slots', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/doctors/${c.doctor.staffId}/slots`, permission: 'appointment.read', query: () => ({ date: tomorrowLocal() }) },
  { name: 'list appointments', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/appointments`, permission: 'appointment.read' },
  { name: 'appointment stats', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/appointments/stats`, permission: 'appointment.read' },
  { name: 'get appointment', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/appointments/${ZERO}`, permission: 'appointment.read' },
  { name: 'book', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/appointments`, permission: 'appointment.create', body: {} },
  { name: 'cancel', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/appointments/${ZERO}/cancel`, permission: 'appointment.cancel', body: { reason: 'Matrix test' } },
  { name: 'reschedule', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/appointments/${ZERO}/reschedule`, permission: 'appointment.update', body: {} },
  { name: 'check in', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/appointments/${ZERO}/check-in`, permission: 'appointment.checkin' },
  { name: 'consultation status', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/appointments/${ZERO}/status`, permission: 'queue.read', body: { status: 'IN_CONSULTATION' } },
  { name: 'queue', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/queue`, permission: 'queue.read' },
  { name: 'search patients', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/patients`, permission: 'patient.search', query: () => ({ q: 'zz-nobody' }) },
  { name: 'duplicate check', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/patients/duplicate-check`, permission: 'patient.register', body: {} },
  { name: 'register patient', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/patients`, permission: 'patient.register', body: {} },
  { name: 'patient profile', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/patients/${ZERO}`, permission: 'patient.read' },
  { name: 'update patient', method: 'patch', path: (c) => `/hospitals/${c.hospA.id}/patients/${ZERO}`, permission: 'patient.update', body: {} },
  { name: 'list merges', method: 'get', path: (c) => `/hospitals/${c.hospA.id}/patient-merges`, permission: 'patient.read' },
  { name: 'request merge', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/patient-merges`, permission: 'patient.update', body: {} },
  { name: 'decide merge', method: 'post', path: (c) => `/hospitals/${c.hospA.id}/patient-merges/${ZERO}/decision`, permission: 'patient.merge', body: { decision: 'REJECT' } },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    return [route.name, role, (def.permissions as readonly string[]).includes(route.permission), route] as const;
  }),
);

describe('Phase 2 authorization matrix (e2e)', () => {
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
