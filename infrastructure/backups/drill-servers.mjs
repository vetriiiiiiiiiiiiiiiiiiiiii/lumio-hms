// CI helper for the restore drill: starts two throwaway embedded PostgreSQL 17 servers (source and
// scratch) and writes their URLs to $GITHUB_ENV (or prints them). Keeps running until killed.
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { findFreePort, startEmbeddedPostgres } from '../local-postgres/index.mjs';

const password = crypto.randomBytes(18).toString('base64url');
if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${password}`);
const servers = [];
const urls = {};
for (const [name, database] of [['SOURCE', 'lumio_drill_source'], ['SCRATCH', 'lumio_drill_restore']]) {
  const port = await findFreePort();
  servers.push(await startEmbeddedPostgres({ dataDir: mkdtempSync(join(tmpdir(), `drill-${name.toLowerCase()}-`)), port, password, database, persistent: false }));
  urls[`${name}_DATABASE_URL`] = `postgresql://lumio:${password}@127.0.0.1:${port}/${database}`;
}
const lines = Object.entries(urls).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, lines);
else process.stdout.write(lines);
console.error('drill servers ready');
const stop = async () => { for (const s of servers) await s.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
