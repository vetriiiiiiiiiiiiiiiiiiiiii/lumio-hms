import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 4 diagnostics endpoint × every hospital-scoped role, derived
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
const LAB_READ = ['investigation.order', 'lab.order.read', 'lab.catalogue.manage'];
const RAD_READ = ['investigation.order', 'radiology.order.read', 'radiology.catalogue.manage'];
const TEST = { code: 'MTX', name: 'Matrix test', category: 'X', specimenType: 'Serum', price: 1, parameters: [{ code: 'A', name: 'A' }] };
const SVC = { code: 'MTX', name: 'Matrix scan', modality: 'XRAY', price: 1 };

const ROUTES: Route[] = [
  { name: 'list lab tests', method: 'get', path: (c) => `${h(c)}/lab/tests`, permission: 'hospital.read', anyOf: LAB_READ },
  { name: 'create lab test', method: 'post', path: (c) => `${h(c)}/lab/tests`, permission: 'lab.catalogue.manage', body: { ...TEST, code: 'ZZZ' } },
  { name: 'update lab test', method: 'patch', path: (c) => `${h(c)}/lab/tests/${ZERO}`, permission: 'lab.catalogue.manage', body: { price: 2 } },
  { name: 'list lab packages', method: 'get', path: (c) => `${h(c)}/lab/packages`, permission: 'hospital.read', anyOf: LAB_READ },
  { name: 'create lab package', method: 'post', path: (c) => `${h(c)}/lab/packages`, permission: 'lab.catalogue.manage', body: { code: 'P', name: 'Pack', price: 1, testIds: [ZERO, '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01'] } },
  { name: 'update lab package', method: 'patch', path: (c) => `${h(c)}/lab/packages/${ZERO}`, permission: 'lab.catalogue.manage', body: { price: 2 } },
  { name: 'list radiology services', method: 'get', path: (c) => `${h(c)}/radiology/services`, permission: 'hospital.read', anyOf: RAD_READ },
  { name: 'create radiology service', method: 'post', path: (c) => `${h(c)}/radiology/services`, permission: 'radiology.catalogue.manage', body: { ...SVC, code: 'ZZZ' } },
  { name: 'update radiology service', method: 'patch', path: (c) => `${h(c)}/radiology/services/${ZERO}`, permission: 'radiology.catalogue.manage', body: { price: 2 } },
  { name: 'visit investigations', method: 'get', path: (c) => `${h(c)}/visits/${ZERO}/investigations`, permission: 'consultation.read' },
  { name: 'doctor results inbox', method: 'get', path: (c) => `${h(c)}/doctor/results`, permission: 'report.review' },
  { name: 'order lab tests', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/lab-orders`, permission: 'investigation.order', body: { testIds: [ZERO] } },
  { name: 'lab worklist', method: 'get', path: (c) => `${h(c)}/lab/worklist`, permission: 'lab.order.read' },
  { name: 'lab critical alerts', method: 'get', path: (c) => `${h(c)}/lab/critical-alerts`, permission: 'lab.order.read' },
  { name: 'lab order', method: 'get', path: (c) => `${h(c)}/lab-orders/${ZERO}`, permission: 'lab.order.read' },
  { name: 'collect sample', method: 'post', path: (c) => `${h(c)}/lab-orders/${ZERO}/samples`, permission: 'lab.sample.manage', body: { itemIds: [ZERO], specimenType: 'Serum' } },
  { name: 'receive sample', method: 'post', path: (c) => `${h(c)}/lab-samples/${ZERO}/receive`, permission: 'lab.sample.manage' },
  { name: 'reject sample', method: 'post', path: (c) => `${h(c)}/lab-samples/${ZERO}/reject`, permission: 'lab.sample.manage', body: { reason: 'Matrix test' } },
  { name: 'enter results', method: 'put', path: (c) => `${h(c)}/lab-order-items/${ZERO}/results`, permission: 'lab.result.enter', body: { results: [{ parameterId: ZERO, value: '1' }] } },
  { name: 'verify results', method: 'post', path: (c) => `${h(c)}/lab-order-items/${ZERO}/verify`, permission: 'lab.result.verify', body: {} },
  { name: 'send results back', method: 'post', path: (c) => `${h(c)}/lab-order-items/${ZERO}/send-back`, permission: 'lab.result.verify', body: { reason: 'Matrix test' } },
  { name: 'correct results', method: 'post', path: (c) => `${h(c)}/lab-order-items/${ZERO}/correct`, permission: 'lab.result.verify', body: { reason: 'Matrix test' } },
  { name: 'cancel lab test', method: 'post', path: (c) => `${h(c)}/lab-order-items/${ZERO}/cancel`, permission: 'lab.order.read', anyOf: ['investigation.order', 'lab.sample.manage'], body: { reason: 'Matrix test' } },
  { name: 'release lab report', method: 'post', path: (c) => `${h(c)}/lab-orders/${ZERO}/release`, permission: 'lab.report.release' },
  { name: 'review lab results', method: 'post', path: (c) => `${h(c)}/lab-orders/${ZERO}/review`, permission: 'report.review' },
  { name: 'acknowledge critical', method: 'post', path: (c) => `${h(c)}/lab-critical-alerts/${ZERO}/acknowledge`, permission: 'report.review', body: {} },
  { name: 'order radiology', method: 'post', path: (c) => `${h(c)}/visits/${ZERO}/radiology-orders`, permission: 'investigation.order', body: { serviceIds: [ZERO], clinicalIndication: 'Matrix' } },
  { name: 'radiology worklist', method: 'get', path: (c) => `${h(c)}/radiology/worklist`, permission: 'radiology.order.read' },
  { name: 'radiology staff options', method: 'get', path: (c) => `${h(c)}/radiology/staff`, permission: 'radiology.schedule.manage' },
  { name: 'radiology order', method: 'get', path: (c) => `${h(c)}/radiology-orders/${ZERO}`, permission: 'radiology.order.read' },
  { name: 'schedule radiology', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/schedule`, permission: 'radiology.schedule.manage', body: { scheduledAt: '2030-01-01T04:00:00Z' } },
  { name: 'radiology priority', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/priority`, permission: 'radiology.order.read', anyOf: ['radiology.schedule.manage', 'investigation.order'], body: { priority: 'URGENT', reason: 'Matrix test' } },
  { name: 'start radiology', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/start`, permission: 'radiology.schedule.manage', body: {} },
  { name: 'complete radiology', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/complete`, permission: 'radiology.schedule.manage' },
  { name: 'write radiology report', method: 'put', path: (c) => `${h(c)}/radiology-orders/${ZERO}/report`, permission: 'radiology.report.write', body: { findings: 'x' } },
  { name: 'verify radiology report', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/verify`, permission: 'radiology.report.verify' },
  { name: 'correct radiology report', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/correct`, permission: 'radiology.report.write', body: { reason: 'Matrix test' } },
  { name: 'cancel radiology', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/cancel`, permission: 'radiology.order.read', anyOf: ['investigation.order', 'radiology.schedule.manage'], body: { reason: 'Matrix test' } },
  { name: 'review radiology', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/review`, permission: 'report.review' },
  { name: 'attach radiology file', method: 'post', path: (c) => `${h(c)}/radiology-orders/${ZERO}/attachments`, permission: 'radiology.order.read', anyOf: ['radiology.schedule.manage', 'radiology.report.write'] },
  { name: 'download radiology file', method: 'get', path: (c) => `${h(c)}/radiology-attachments/${ZERO}/download`, permission: 'radiology.order.read' },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    const perms = def.permissions as readonly string[];
    return [route.name, role, perms.includes(route.permission) && (!route.anyOf || route.anyOf.some((p) => perms.includes(p))), route] as const;
  }),
);

describe('Phase 4 authorization matrix (e2e)', () => {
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
