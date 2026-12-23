import { SYSTEM_ROLES } from '@lumio/permissions';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/**
 * Authorization matrix for every Phase 5 pharmacy, inventory and billing endpoint × every hospital-scoped role, derived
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
const STOCK_READ = ['inventory.read', 'pharmacy.prescription.read', 'inventory.manage'];
const BILL_READ = ['billing.invoice.read', 'billing.invoice.create'];
const MED = { code: 'MTX', genericName: 'Matrix', form: 'Tablet', unit: 'tablet', sellingPrice: 1 };
const LINE = { medicineId: ZERO, batchNumber: 'B1', expiryDate: '2030-01-01', quantity: 1, purchasePrice: 1 };

const ROUTES: Route[] = [
  { name: 'list medicines', method: 'get', path: (c) => `${h(c)}/medicines`, permission: 'hospital.read', anyOf: STOCK_READ },
  { name: 'create medicine', method: 'post', path: (c) => `${h(c)}/medicines`, permission: 'inventory.manage', body: { ...MED, code: 'ZZZ' } },
  { name: 'update medicine', method: 'patch', path: (c) => `${h(c)}/medicines/${ZERO}`, permission: 'inventory.manage', body: { sellingPrice: 2 } },
  { name: 'list suppliers', method: 'get', path: (c) => `${h(c)}/suppliers`, permission: 'inventory.read' },
  { name: 'create supplier', method: 'post', path: (c) => `${h(c)}/suppliers`, permission: 'inventory.manage', body: { name: 'Matrix supplier' } },
  { name: 'warehouses', method: 'get', path: (c) => `${h(c)}/warehouses`, permission: 'hospital.read', anyOf: STOCK_READ },
  { name: 'stock', method: 'get', path: (c) => `${h(c)}/inventory/stock`, permission: 'hospital.read', anyOf: STOCK_READ },
  { name: 'stock alerts', method: 'get', path: (c) => `${h(c)}/inventory/alerts`, permission: 'hospital.read', anyOf: STOCK_READ },
  { name: 'set tray', method: 'put', path: (c) => `${h(c)}/inventory/trays`, permission: 'inventory.read', anyOf: ['inventory.manage', 'pharmacy.dispense'], body: { warehouseId: ZERO, medicineId: ZERO, location: 'A1' } },
  { name: 'expiry list', method: 'get', path: (c) => `${h(c)}/inventory/expiry`, permission: 'inventory.read' },
  { name: 'ledger', method: 'get', path: (c) => `${h(c)}/inventory/ledger`, permission: 'inventory.read' },
  { name: 'reconciliation', method: 'get', path: (c) => `${h(c)}/inventory/reconciliation`, permission: 'inventory.manage' },
  { name: 'list receipts', method: 'get', path: (c) => `${h(c)}/inventory/receipts`, permission: 'inventory.read' },
  { name: 'receive goods', method: 'post', path: (c) => `${h(c)}/inventory/receipts`, permission: 'inventory.manage', body: { warehouseId: ZERO, supplierId: ZERO, items: [LINE] } },
  { name: 'receipt', method: 'get', path: (c) => `${h(c)}/inventory/receipts/${ZERO}`, permission: 'inventory.read' },
  { name: 'adjust stock', method: 'post', path: (c) => `${h(c)}/inventory/adjustments`, permission: 'inventory.manage', body: { warehouseId: ZERO, batchId: ZERO, quantity: -1, kind: 'COUNT', reason: 'Matrix test' } },
  { name: 'list transfers', method: 'get', path: (c) => `${h(c)}/stock-transfers`, permission: 'inventory.read' },
  { name: 'request transfer', method: 'post', path: (c) => `${h(c)}/stock-transfers`, permission: 'inventory.manage', body: { fromWarehouseId: ZERO, toWarehouseId: '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01', items: [{ batchId: ZERO, quantity: 1 }] } },
  { name: 'transfer', method: 'get', path: (c) => `${h(c)}/stock-transfers/${ZERO}`, permission: 'inventory.read' },
  { name: 'approve transfer', method: 'post', path: (c) => `${h(c)}/stock-transfers/${ZERO}/approve`, permission: 'inventory.transfer.approve' },
  { name: 'dispatch transfer', method: 'post', path: (c) => `${h(c)}/stock-transfers/${ZERO}/dispatch`, permission: 'inventory.manage' },
  { name: 'receive transfer', method: 'post', path: (c) => `${h(c)}/stock-transfers/${ZERO}/receive`, permission: 'inventory.manage' },
  { name: 'cancel transfer', method: 'post', path: (c) => `${h(c)}/stock-transfers/${ZERO}/cancel`, permission: 'inventory.manage', body: { reason: 'Matrix test' } },
  { name: 'pharmacy queue', method: 'get', path: (c) => `${h(c)}/pharmacy/queue`, permission: 'pharmacy.prescription.read' },
  { name: 'formulary', method: 'get', path: (c) => `${h(c)}/pharmacy/formulary`, permission: 'hospital.read', anyOf: ['prescription.create', 'pharmacy.prescription.read'] },
  { name: 'issue token', method: 'post', path: (c) => `${h(c)}/pharmacy/dispensations`, permission: 'pharmacy.token.manage', body: { prescriptionId: ZERO } },
  { name: 'dispensation', method: 'get', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}`, permission: 'pharmacy.prescription.read' },
  { name: 'suggestions', method: 'get', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}/suggestions`, permission: 'pharmacy.prescription.read' },
  { name: 'assist', method: 'get', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}/assist`, permission: 'pharmacy.prescription.read' },
  { name: 'prepare', method: 'post', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}/prepare`, permission: 'pharmacy.dispense', body: { items: [{ itemId: ZERO, quantity: 0 }] } },
  { name: 'dispense', method: 'post', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}/dispense`, permission: 'pharmacy.dispense' },
  { name: 'cancel dispensation', method: 'post', path: (c) => `${h(c)}/pharmacy/dispensations/${ZERO}/cancel`, permission: 'pharmacy.token.manage', body: { reason: 'Matrix test' } },
  { name: 'billable services', method: 'get', path: (c) => `${h(c)}/billing/services`, permission: 'hospital.read', anyOf: [...BILL_READ, 'hospital.settings.manage'] },
  { name: 'create service', method: 'post', path: (c) => `${h(c)}/billing/services`, permission: 'hospital.settings.manage', body: { code: 'ZZZ', name: 'Matrix', category: 'OTHER', price: 1 } },
  { name: 'update service', method: 'patch', path: (c) => `${h(c)}/billing/services/${ZERO}`, permission: 'hospital.settings.manage', body: { price: 2 } },
  { name: 'patient visits for billing', method: 'get', path: (c) => `${h(c)}/billing/patients/${ZERO}/visits`, permission: 'hospital.read', anyOf: BILL_READ },
  { name: 'visit charges', method: 'get', path: (c) => `${h(c)}/billing/visits/${ZERO}/charges`, permission: 'hospital.read', anyOf: BILL_READ },
  { name: 'due today', method: 'get', path: (c) => `${h(c)}/billing/due`, permission: 'billing.invoice.read' },
  { name: 'list invoices', method: 'get', path: (c) => `${h(c)}/billing/invoices`, permission: 'billing.invoice.read' },
  { name: 'create invoice', method: 'post', path: (c) => `${h(c)}/billing/invoices`, permission: 'billing.invoice.create', body: { patientId: ZERO } },
  { name: 'invoice', method: 'get', path: (c) => `${h(c)}/billing/invoices/${ZERO}`, permission: 'billing.invoice.read' },
  { name: 'pull visit charges', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/visit-charges`, permission: 'billing.invoice.create' },
  { name: 'add invoice line', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/items`, permission: 'billing.invoice.create', body: { serviceId: ZERO } },
  { name: 'remove invoice line', method: 'delete', path: (c) => `${h(c)}/billing/invoices/${ZERO}/items/${ZERO}`, permission: 'billing.invoice.create' },
  { name: 'discount', method: 'put', path: (c) => `${h(c)}/billing/invoices/${ZERO}/items/${ZERO}/discount`, permission: 'billing.discount.approve', body: { discount: 0 } },
  { name: 'finalize invoice', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/finalize`, permission: 'billing.invoice.create' },
  { name: 'cancel invoice', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/cancel`, permission: 'billing.invoice.create', body: { reason: 'Matrix test' } },
  { name: 'record payment', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/payments`, permission: 'billing.payment.receive', body: { amount: 1, method: 'UPI', reference: 'UPI-1', idempotencyKey: 'matrix-key-1' } },
  { name: 'refund', method: 'post', path: (c) => `${h(c)}/billing/invoices/${ZERO}/refunds`, permission: 'billing.refund.process', body: { paymentId: ZERO, amount: 1, method: 'UPI', reason: 'Matrix test', idempotencyKey: 'matrix-key-2' } },
  { name: 'my cashier session', method: 'get', path: (c) => `${h(c)}/billing/session`, permission: 'billing.payment.receive' },
  { name: 'close session', method: 'post', path: (c) => `${h(c)}/billing/session/close`, permission: 'billing.payment.receive', body: { countedCash: 0 } },
  { name: 'cashier sessions', method: 'get', path: (c) => `${h(c)}/billing/sessions`, permission: 'billing.reconcile' },
  { name: 'daily report', method: 'get', path: (c) => `${h(c)}/billing/reports/daily`, permission: 'billing.reconcile' },
];

const MATRIX = ROUTES.flatMap((route) =>
  HOSPITAL_ROLES.map((role) => {
    const def = SYSTEM_ROLES.find((r) => r.code === role)!;
    const perms = def.permissions as readonly string[];
    return [route.name, role, perms.includes(route.permission) && (!route.anyOf || route.anyOf.some((p) => perms.includes(p))), route] as const;
  }),
);

describe('Phase 5 authorization matrix (e2e)', () => {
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
