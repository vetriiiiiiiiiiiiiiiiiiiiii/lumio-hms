import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Boots a throwaway PostgreSQL 17 (unless TEST_DATABASE_URL is provided, e.g. in CI),
 * applies the real migrations and seeds reference data (permissions + roles).
 */
export default async function globalSetup(): Promise<void> {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    // embedded-postgres is ESM-only; Node 22 can require() it synchronously.
    const { startEmbeddedPostgres } = await import('@lumio/local-postgres');
    const dataDir = mkdtempSync(join(tmpdir(), 'lumio-test-pg-'));
    const pg = await startEmbeddedPostgres({ dataDir, database: 'lumio_test' });
    (globalThis as { __LUMIO_PG__?: { stop: () => Promise<void> } }).__LUMIO_PG__ = pg;
    url = pg.url;
  }
  process.env.DATABASE_URL = url;
  writeFileSync(join(tmpdir(), 'lumio-test-db-url'), url, { mode: 0o600 });

  const schema = resolve(__dirname, '../../../prisma/schema.prisma');
  const prismaBin = resolve(__dirname, '../node_modules/.bin/prisma');
  execFileSync(prismaBin, ['migrate', 'deploy', '--schema', schema], { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });

  const { PrismaClient } = await import('@lumio/db');
  const { seedReferenceData } = await import('@lumio/db/dist/src/seed');
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await seedReferenceData(prisma);
  await prisma.$disconnect();
}
