import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, tomorrowLocal, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 3 clinical endpoint × every hospital-scoped role, derived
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

const WRITE_CLINICAL = ['consultation.write', 'nursing.observation.write'];
const h = (c: Clinic) => `/hospitals/${c.hospA.id}`;

const ROUTES: Route[] = [
  { name: 'doctor worklist', method: 'get', path: (c) => `${h(c)}/doctor/worklist`, permission: 'consultation.read' },
  { name: 'consultation workspace', method: 'get', path: (c) => `${h(c)}/visits/${ZERO}/consultation-workspace`, permission: 'consultation.read' },
  { name: 'start consultation', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/consultation`, permission: 'consultation.write' },
  { name: 'save consultation', method: 'patch', path: (c) => `${h(c)}/consultations/${ZERO}`, permission: 'consultation.write', body: { plan: 'x' } },
  { name: 'finalize consultation', method: 'post', path: (c) => `${h(c)}/consultations/${ZERO}/finalize`, permission: 'consultation.write', body: {} },
  { name: 'amend consultation', method: 'post', path: (c) => `${h(c)}/consultations/${ZERO}/amend`, permission: 'consultation.write', body: { plan: 'x', reason: 'Matrix test' } },
  { name: 'consultation versions', method: 'get', path: (c) => `${h(c)}/consultations/${ZERO}/versions`, permission: 'consultation.read' },
  { name: 'add diagnosis', method: 'post', path: (c) => `${h(c)}/consultations/${ZERO}/diagnoses`, permission: 'consultation.write', body: { description: 'Test' } },
  { name: 'update diagnosis', method: 'patch', path: (c) => `${h(c)}/diagnoses/${ZERO}`, permission: 'consultation.write', body: { status: 'RESOLVED' } },
  { name: 'add note', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/notes`, permission: 'consultation.read', anyOf: WRITE_CLINICAL, body: { text: 'x' } },
  { name: 'record vitals', method: 'post', path: (c) => `${h(c)}/patients/${ZERO}/vitals`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { pulseBpm: 80 } },
  { name: 'list vitals', method: 'get', path: (c) => `${h(c)}/patients/${ZERO}/vitals`, permission: 'patient.clinical.read' },
  { name: 'vital in error', method: 'post', path: (c) => `${h(c)}/vitals/${ZERO}/entered-in-error`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { reason: 'Matrix test' } },
  { name: 'list allergies', method: 'get', path: (c) => `${h(c)}/patients/${ZERO}/allergies`, permission: 'patient.clinical.read' },
  { name: 'add allergy', method: 'post', path: (c) => `${h(c)}/patients/${ZERO}/allergies`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { allergen: 'Dust', category: 'OTHER' } },
  { name: 'allergy status', method: 'post', path: (c) => `${h(c)}/allergies/${ZERO}/status`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { status: 'INACTIVE' } },
  { name: 'list history', method: 'get', path: (c) => `${h(c)}/patients/${ZERO}/medical-history`, permission: 'patient.clinical.read' },
  { name: 'add history', method: 'post', path: (c) => `${h(c)}/patients/${ZERO}/medical-history`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { type: 'CONDITION', description: 'Test' } },
  { name: 'history status', method: 'post', path: (c) => `${h(c)}/medical-history/${ZERO}/status`, permission: 'patient.read', anyOf: WRITE_CLINICAL, body: { status: 'RESOLVED' } },
  { name: 'timeline', method: 'get', path: (c) => `${h(c)}/patients/${ZERO}/timeline`, permission: 'patient.clinical.read' },
  { name: 'draft prescription', method: 'post', path: (c) => `${h(c)}/consultations/${ZERO}/prescriptions`, permission: 'prescription.create', body: { items: [{ medicineName: 'Test', dose: '1', route: 'Oral', frequency: 'OD' }] } },
  { name: 'edit prescription', method: 'put', path: (c) => `${h(c)}/prescriptions/${ZERO}`, permission: 'prescription.create', body: { items: [{ medicineName: 'Test', dose: '1', route: 'Oral', frequency: 'OD' }] } },
  { name: 'discard prescription', method: 'delete', path: (c) => `${h(c)}/prescriptions/${ZERO}`, permission: 'prescription.create' },
  { name: 'finalize prescription', method: 'post', path: (c) => `${h(c)}/prescriptions/${ZERO}/finalize`, permission: 'prescription.finalize', body: {} },
  { name: 'revise prescription', method: 'post', path: (c) => `${h(c)}/prescriptions/${ZERO}/revise`, permission: 'prescription.create' },
  { name: 'cancel prescription', method: 'post', path: (c) => `${h(c)}/prescriptions/${ZERO}/cancel`, permission: 'prescription.finalize', body: { reason: 'Matrix test' } },
  { name: 'print prescription', method: 'get', path: (c) => `${h(c)}/prescriptions/${ZERO}/print`, permission: 'consultation.read' },
  { name: 'plan follow-up', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/follow-up`, permission: 'consultation.write', body: { recommendedDate: tomorrowLocal() } },
  { name: 'list follow-ups', method: 'get', path: (c) => `${h(c)}/follow-ups`, permission: 'appointment.read' },
  { name: 'book follow-up', method: 'post', path: (c) => `${h(c)}/follow-ups/${ZERO}/book`, permission: 'appointment.read', anyOf: ['appointment.create', 'consultation.write'], body: { startAt: '2030-01-01T04:00:00Z' } },
  { name: 'cancel follow-up', method: 'post', path: (c) => `${h(c)}/follow-ups/${ZERO}/cancel`, permission: 'appointment.read' },
  { name: 'refer', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/referrals`, permission: 'consultation.write', body: { externalFacility: 'Elsewhere', reason: 'Matrix test' } },
  { name: 'respond to referral', method: 'post', path: (c) => `${h(c)}/referrals/${ZERO}/respond`, permission: 'consultation.read', body: { status: 'ACCEPTED' } },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    const perms = def.permissions as readonly string[];
    return [route.name, role, perms.includes(route.permission) && (!route.anyOf || route.anyOf.some((p) => perms.includes(p))), route] as const;
  }),
);

describe('Phase 3 authorization matrix (e2e)', () => {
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
