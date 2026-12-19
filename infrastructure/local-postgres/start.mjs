// Starts a persistent local PostgreSQL for development: `pnpm db:local`.
// Data lives in .local/pgdata (git-ignored). The password is generated once and stored in
// .local/pg-password so DATABASE_URL stays stable between runs.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { startEmbeddedPostgres } from './index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const localDir = resolve(root, '.local');
mkdirSync(localDir, { recursive: true });
const pwFile = resolve(localDir, 'pg-password');
if (!existsSync(pwFile)) writeFileSync(pwFile, crypto.randomBytes(18).toString('base64url'), { mode: 0o600 });
const password = readFileSync(pwFile, 'utf8').trim();
const port = Number(process.env.LOCAL_PG_PORT ?? 5433);

const pg = await startEmbeddedPostgres({ dataDir: resolve(localDir, 'pgdata'), port, password, persistent: true });
console.log(`Local PostgreSQL 17 running on 127.0.0.1:${port}`);
console.log('Put this in .env as DATABASE_URL (the password is stored in .local/pg-password):');
console.log(`  postgresql://lumio:<password from .local/pg-password>@127.0.0.1:${port}/lumio_hms?schema=public`);
console.log('Press Ctrl+C to stop.');
const shutdown = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
setInterval(() => {}, 1 << 30);
