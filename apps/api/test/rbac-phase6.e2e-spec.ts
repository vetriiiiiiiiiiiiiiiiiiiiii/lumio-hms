import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 6 IPD and nursing endpoint × every hospital-scoped role, derived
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
const A = (c: Clinic) => `${h(c)}/admissions/${ZERO}`;

const ROUTES: Route[] = [
  { name: 'wards', method: 'get', path: (c) => `${h(c)}/wards`, permission: 'hospital.read', anyOf: ['admission.read', 'bed.manage'] },
  { name: 'create ward', method: 'post', path: (c) => `${h(c)}/wards`, permission: 'bed.manage', body: { code: 'MTX', name: 'Matrix ward', dailyRate: 1 } },
  { name: 'update ward', method: 'patch', path: (c) => `${h(c)}/wards/${ZERO}`, permission: 'bed.manage', body: { dailyRate: 2 } },
  { name: 'add beds', method: 'post', path: (c) => `${h(c)}/wards/${ZERO}/beds`, permission: 'bed.manage', body: { codes: ['M1'] } },
  { name: 'bed board', method: 'get', path: (c) => `${h(c)}/beds`, permission: 'hospital.read', anyOf: ['admission.read', 'bed.manage'] },
  { name: 'bed status', method: 'put', path: (c) => `${h(c)}/beds/${ZERO}/status`, permission: 'hospital.read', anyOf: ['bed.manage', 'admission.manage', 'nursing.observation.write'], body: { status: 'AVAILABLE' } },
  { name: 'list admissions', method: 'get', path: (c) => `${h(c)}/admissions`, permission: 'admission.read' },
  { name: 'request admission', method: 'post', path: (c) => `${h(c)}/admissions`, permission: 'admission.manage', body: { patientId: ZERO, reason: 'Matrix test' } },
  { name: 'admission', method: 'get', path: A, permission: 'admission.read' },
  { name: 'admit', method: 'post', path: (c) => `${A(c)}/admit`, permission: 'admission.manage', body: { bedId: ZERO } },
  { name: 'transfer bed', method: 'post', path: (c) => `${A(c)}/transfer`, permission: 'admission.manage', body: { bedId: ZERO, reason: 'Matrix test' } },
  { name: 'cancel admission', method: 'post', path: (c) => `${A(c)}/cancel`, permission: 'admission.manage', body: { reason: 'Matrix test' } },
  { name: 'approve discharge', method: 'post', path: (c) => `${A(c)}/approve-discharge`, permission: 'admission.discharge.approve' },
  { name: 'discharge', method: 'post', path: (c) => `${A(c)}/discharge`, permission: 'admission.manage' },
  { name: 'nurses', method: 'get', path: (c) => `${h(c)}/nurses`, permission: 'nursing.assign' },
  { name: 'assign nurse', method: 'post', path: (c) => `${A(c)}/nurses`, permission: 'nursing.assign', body: {} },
  { name: 'end assignment', method: 'delete', path: (c) => `${A(c)}/nurses/${ZERO}`, permission: 'nursing.assign' },
  { name: 'chart', method: 'get', path: (c) => `${A(c)}/chart`, permission: 'patient.clinical.read' },
  { name: 'observation', method: 'post', path: (c) => `${A(c)}/observations`, permission: 'nursing.observation.write', body: { pulse: 80 } },
  { name: 'nursing note', method: 'post', path: (c) => `${A(c)}/notes`, permission: 'patient.clinical.read', anyOf: ['nursing.observation.write', 'consultation.write'], body: { text: 'Matrix note' } },
  { name: 'medication order', method: 'post', path: (c) => `${A(c)}/medication-orders`, permission: 'prescription.create', body: { medicineName: 'Matrix', dose: '1', route: 'Oral', frequency: 'Daily', scheduleTimes: ['08:00'] } },
  { name: 'stop medication', method: 'post', path: (c) => `${A(c)}/medication-orders/${ZERO}/stop`, permission: 'prescription.create', body: { reason: 'Matrix test' } },
  { name: 'medication chart', method: 'get', path: (c) => `${A(c)}/mar`, permission: 'patient.clinical.read' },
  { name: 'record dose', method: 'post', path: (c) => `${A(c)}/administrations`, permission: 'nursing.medication.administer', body: { orderId: ZERO, status: 'ADMINISTERED' } },
  { name: 'save discharge summary', method: 'put', path: (c) => `${A(c)}/discharge-summary`, permission: 'admission.discharge.approve', body: { finalDiagnosis: 'Matrix', courseInHospital: 'Matrix', conditionAtDischarge: 'Matrix' } },
  { name: 'sign discharge summary', method: 'post', path: (c) => `${A(c)}/discharge-summary/finalize`, permission: 'admission.discharge.approve', body: {} },
  { name: 'release discharge summary', method: 'post', path: (c) => `${A(c)}/discharge-summary/release`, permission: 'admission.discharge.approve' },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    const perms = def.permissions as readonly string[];
    return [route.name, role, perms.includes(route.permission) && (!route.anyOf || route.anyOf.some((p) => perms.includes(p))), route] as const;
  }),
);

describe('Phase 6 authorization matrix (e2e)', () => {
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
