import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Which hospitals the database may show to the current request (defence in depth under the
 * API's own checks). Hospital routes are restricted to their verified hospital; PostgreSQL
 * row-level security then hides other hospitals' rows even if a query forgets its filter.
 * Requests that are not hospital-scoped (patient self-service, platform, background jobs) are
 * not restricted here; their access rules are enforced in the API.
 */
export type ScopeIds = readonly string[] | 'all';
interface Store {
  ids?: ScopeIds;
  inTx?: boolean;
}

const als = new AsyncLocalStorage<Store>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dbScope = {
  /** Starts an empty scope for one request (middleware). */
  enter<T>(fn: () => T): T {
    return als.run({}, fn);
  },

  /** Restricts the current request to one hospital; called once the hospital scope is verified. */
  restrict(hospitalId: string): void {
    const s = als.getStore();
    if (s && UUID.test(hospitalId)) s.ids = [hospitalId];
  },

  /**
   * Runs `fn` with a wider set of hospitals, for the few reads that cross hospitals on purpose
   * (consented records, inter-hospital transfers, patient merges). Must wrap the whole unit of
   * work, including any transaction it starts.
   */
  widen<T>(ids: ScopeIds, fn: () => Promise<T>): Promise<T> {
    const s = als.getStore();
    if (!s?.ids) return fn();
    if (s.inTx) throw new Error('dbScope.widen must be called outside a transaction');
    if (ids !== 'all' && !ids.every((id) => UUID.test(id))) throw new Error('dbScope.widen: invalid hospital id');
    // Await inside the scope: Prisma queries are lazy and must run while the scope is active.
    return als.run({ ids }, async () => await fn());
  },

  /** Value for lumio.hospital_ids: undefined = not restricted, '*' = all hospitals, else a comma list. */
  setting(): string | undefined {
    const ids = als.getStore()?.ids;
    if (!ids) return undefined;
    return ids === 'all' ? '*' : ids.join(',');
  },

  inTx(): boolean {
    return Boolean(als.getStore()?.inTx);
  },

  /** Marks work running inside a transaction whose first statement set the scope. */
  runInTx<T>(fn: () => T): T {
    return als.run({ ...(als.getStore() ?? {}), inTx: true }, fn);
  },
};
