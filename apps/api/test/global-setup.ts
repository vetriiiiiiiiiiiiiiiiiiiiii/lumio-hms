import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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

  // The API and tests connect as an ordinary role, like production: superusers skip row-level
  // security, so testing as one would prove nothing about hospital isolation in the database.
  const appPassword = randomBytes(18).toString('base64url');
  await prisma.$executeRawUnsafe(`DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'lumio_test_app') THEN ALTER ROLE lumio_test_app LOGIN PASSWORD '${appPassword}';
    ELSE CREATE ROLE lumio_test_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${appPassword}'; END IF; END $$`);
  await prisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO lumio_test_app');
  await prisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES ON ALL TABLES IN SCHEMA public TO lumio_test_app');
  await prisma.$executeRawUnsafe('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO lumio_test_app');
  await prisma.$executeRawUnsafe('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO lumio_test_app');
  await prisma.$disconnect();
  const appUrl = new URL(url);
  appUrl.username = 'lumio_test_app';
  appUrl.password = appPassword;
  process.env.DATABASE_URL = appUrl.toString();
  writeFileSync(join(tmpdir(), 'lumio-test-db-url'), appUrl.toString(), { mode: 0o600 });
}
