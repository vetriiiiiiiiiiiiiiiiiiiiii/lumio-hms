// Embedded PostgreSQL helper for local development and automated tests.
// Production and CI use the official Docker image (infrastructure/docker).
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import net from 'node:net';
import crypto from 'node:crypto';

export async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Starts PostgreSQL 17 on 127.0.0.1.
 * @param {{ dataDir: string, port?: number, database?: string, persistent?: boolean, password?: string }} opts
 * @returns {Promise<{ url: string, port: number, stop: () => Promise<void> }>}
 */
export async function startEmbeddedPostgres(opts) {
  const port = opts.port ?? (await findFreePort());
  const database = opts.database ?? 'lumio_hms';
  const password = opts.password ?? crypto.randomBytes(18).toString('base64url');
  const pg = new EmbeddedPostgres({
    databaseDir: opts.dataDir,
    user: 'lumio',
    password,
    port,
    persistent: opts.persistent ?? false,
    onLog: () => {},
    onError: (msg) => {
      if (process.env.DEBUG_EMBEDDED_PG) console.error(msg);
    },
  });
  if (!existsSync(`${opts.dataDir}/PG_VERSION`)) await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase(database);
  } catch {
    // already exists (persistent data dir)
  }
  return {
    port,
    url: `postgresql://lumio:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}?schema=public`,
    stop: () => pg.stop(),
  };
}
