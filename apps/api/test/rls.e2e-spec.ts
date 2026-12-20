import { dbScope } from '../src/common/prisma/db-scope';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { createTestApp, type TestContext } from './helpers/app';
import { createOrgWithHospitals, uniq } from './helpers/factory';

/** Tables that carry hospitalId but are shared on purpose (documented in DATABASE_DESIGN.md). */
const SHARED_BY_DESIGN = ['allergies', 'audit_logs', 'notification_templates', 'notifications', 'patient_consents', 'patient_merge_requests', 'staff', 'support_access_grants', 'transactional_outbox', 'user_hospital_access', 'user_roles'];

describe('Row-level security (e2e)', () => {
  let ctx: TestContext;
  let db: PrismaService;
  let A: string;
  let B: string;
  let deptA: string;
  let deptB: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.app.get(PrismaService);
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 2);
    A = hospitals[0]!.id;
    B = hospitals[1]!.id;
    deptA = (await ctx.prisma.department.create({ data: { hospitalId: A, code: `RA${uniq()}`, name: 'RLS A', type: 'CLINICAL' } })).id;
    deptB = (await ctx.prisma.department.create({ data: { hospitalId: B, code: `RB${uniq()}`, name: 'RLS B', type: 'CLINICAL' } })).id;
  });
  afterAll(() => ctx.close());

  // Like a request: the query is started and awaited inside the request's scope.
  const inScope = <T>(hospitalId: string, fn: () => Promise<T>) => dbScope.enter(async () => { dbScope.restrict(hospitalId); return await fn(); });
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  it('the API connects as an ordinary role (superusers would skip the policies)', async () => {
    const [r] = await ctx.prisma.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('every table with a hospitalId is either protected (forced) or on the shared-by-design list', async () => {
    const rows = await ctx.prisma.$queryRaw<Array<{ table: string; rls: boolean; forced: boolean; policies: number }>>`
      SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'hospital_isolation') AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'hospitalId' AND NOT a.attisdropped)
      ORDER BY 1`;
    const unprotected = rows.filter((r) => !(r.rls && r.forced && r.policies === 1)).map((r) => r.table);
    expect(unprotected.sort()).toEqual([...SHARED_BY_DESIGN].sort());
    expect(rows.length - SHARED_BY_DESIGN.length).toBeGreaterThanOrEqual(48);
  });

  it('a hospital-scoped request sees only its hospital, even when a query forgets the filter', async () => {
    const all = await inScope(A, () => db.department.findMany({ where: { id: { in: [deptA, deptB] } } }));
    expect(ids(all)).toEqual([deptA]);
    expect(await inScope(A, () => db.department.findUnique({ where: { id: deptB } }))).toBeNull();
    expect(await inScope(A, () => db.department.count({ where: { id: { in: [deptA, deptB] } } }))).toBe(1);
  });

  it('also inside interactive and batch transactions', async () => {
    const viaTx = await inScope(B, () => db.$transaction(async (tx) => tx.department.findMany({ where: { id: { in: [deptA, deptB] } } })));
    expect(ids(viaTx)).toEqual([deptB]);
    const [list, count] = await inScope(B, () => db.$transaction([db.department.findMany({ where: { id: { in: [deptA, deptB] } } }), db.department.count({ where: { id: { in: [deptA, deptB] } } })]));
    expect(ids(list)).toEqual([deptB]);
    expect(count).toBe(1);
    const raw = await inScope(B, () => db.$transaction(async (tx) => tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM departments WHERE id IN (${deptA}::uuid, ${deptB}::uuid)`));
    expect(ids(raw)).toEqual([deptB]);
  });

  it('cannot write into, move rows to, or change another hospital', async () => {
    await expect(inScope(A, () => db.department.create({ data: { hospitalId: B, code: `X${uniq()}`, name: 'Sneaky', type: 'CLINICAL' } }))).rejects.toThrow(/row-level security/);
    await expect(inScope(A, () => db.department.update({ where: { id: deptA }, data: { hospitalId: B } }))).rejects.toThrow(/row-level security/);
    const touched = await inScope(A, () => db.department.updateMany({ where: { id: deptB }, data: { name: 'Hacked' } }));
    expect(touched.count).toBe(0);
    const deleted = await inScope(A, () => db.department.deleteMany({ where: { id: deptB } }));
    expect(deleted.count).toBe(0);
    expect((await ctx.prisma.department.findUniqueOrThrow({ where: { id: deptB } })).name).toBe('RLS B');
  });

  it('widen() opens exactly the hospitals asked for, and only for that work', async () => {
    const both = await inScope(A, () => dbScope.widen([A, B], async () => await db.department.findMany({ where: { id: { in: [deptA, deptB] } } })));
    expect(ids(both).sort()).toEqual([deptA, deptB].sort());
    const allTx = await inScope(A, () => dbScope.widen('all', () => db.$transaction(async (tx) => tx.department.count({ where: { id: { in: [deptA, deptB] } } }))));
    expect(allTx).toBe(2);
    const after = await inScope(A, async () => {
      await dbScope.widen('all', async () => undefined);
      return db.department.count({ where: { id: { in: [deptA, deptB] } } });
    });
    expect(after).toBe(1);
    await expect(inScope(A, () => db.$transaction(async () => dbScope.widen('all', async () => 1)))).rejects.toThrow(/outside a transaction/);
    await expect(inScope(A, () => dbScope.widen(["x' OR true --"], async () => 1))).rejects.toThrow(/invalid hospital id/);
  });

  it('is not restricted outside hospital routes (patient self-service, platform, jobs)', async () => {
    expect(await db.department.count({ where: { id: { in: [deptA, deptB] } } })).toBe(2);
    expect(await dbScope.enter(async () => await db.department.count({ where: { id: { in: [deptA, deptB] } } }))).toBe(2);
  });

  it('the setting cannot leak from one request to the next on a pooled connection', async () => {
    await inScope(A, () => db.department.findMany({ where: { id: deptA } }));
    const [r] = await ctx.prisma.$queryRaw<Array<{ v: string | null }>>`SELECT current_setting('lumio.hospital_ids', true) AS v`;
    expect(r!.v ?? '').toBe('');
    expect(await db.department.count({ where: { id: { in: [deptA, deptB] } } })).toBe(2);
  });

  it('a forged setting value is rejected by PostgreSQL rather than widening access', async () => {
    await expect(ctx.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('lumio.hospital_ids', ${"x') OR (true"}, true)`;
      return tx.department.findMany({ where: { id: deptB } });
    })).rejects.toThrow(/invalid input syntax for type uuid/);
  });
});
