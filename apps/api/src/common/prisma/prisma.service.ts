import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@lumio/db';
import { dbScope } from './db-scope';

/**
 * Prisma client that tells PostgreSQL which hospitals the current request may see.
 * Each query of a hospital-scoped request runs in a short transaction whose first statement is
 * set_config('lumio.hospital_ids', …, true); interactive and batch transactions set it once at
 * the start. Row-level security policies (see docs/DATABASE_DESIGN.md) use that setting.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    // Query logging is deliberately off: queries can carry patient data.
    super({ log: ['warn', 'error'] });
    return scoped(this) as this;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

type TxFn = (tx: unknown) => Promise<unknown>;

function scoped(base: PrismaClient): PrismaClient {
  const setScope = (db: Pick<PrismaClient, '$executeRaw'>, value: string) => db.$executeRaw`SELECT set_config('lumio.hospital_ids', ${value}, true)`;

  const ext = base.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const value = dbScope.setting();
          if (value === undefined || dbScope.inTx()) return query(args);
          const [, result] = await base.$transaction([setScope(base, value), query(args) as never]);
          return result;
        },
      },
    },
  });

  const transaction = (arg: TxFn | unknown[], options?: Record<string, unknown>) => {
    const value = dbScope.setting();
    if (typeof arg === 'function') {
      if (value === undefined) return ext.$transaction(arg as never, options as never);
      return dbScope.runInTx(() =>
        ext.$transaction(async (tx) => {
          await setScope(tx as never, value);
          return (arg as TxFn)(tx);
        }, options as never),
      );
    }
    if (value === undefined) return base.$transaction(arg as never, options as never);
    return dbScope.runInTx(() => base.$transaction([setScope(base, value), ...(arg as never[])] as never, options as never)).then((r: unknown[]) => r.slice(1));
  };

  return new Proxy(ext, {
    get(target, prop, receiver) {
      if (prop === '$transaction') return transaction;
      if (prop === 'onModuleInit') return () => base.$connect();
      if (prop === 'onModuleDestroy') return () => base.$disconnect();
      if (prop === '$connect') return () => base.$connect();
      if (prop === '$disconnect') return () => base.$disconnect();
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as PrismaClient;
}
