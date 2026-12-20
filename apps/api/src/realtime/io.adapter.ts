import { Logger, type INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/postgres-adapter';
import { Pool } from 'pg';
import type { Server, ServerOptions } from 'socket.io';
import type { AppConfig } from '../common/config/env';

/** A node-postgres connection string from DATABASE_URL, without Prisma-only parameters. */
export function pgConnectionString(databaseUrl: string): string {
  const u = new URL(databaseUrl);
  for (const k of [...u.searchParams.keys()]) if (!['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'application_name'].includes(k)) u.searchParams.delete(k);
  return u.toString();
}

/**
 * Socket.IO with the same origin allowlist as the REST API, websocket transport only (so no sticky
 * sessions are needed behind a load balancer). With REALTIME_ADAPTER=postgres, rooms span every API
 * server through PostgreSQL LISTEN/NOTIFY: an event published on one server reaches clients on all.
 */
export class LumioIoAdapter extends IoAdapter {
  private readonly log = new Logger('Realtime');
  private pool: Pool | null = null;

  constructor(app: INestApplicationContext, private readonly config: AppConfig) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    const allowed = (origin: string | undefined) => !origin || this.config.CORS_ORIGINS.includes(origin);
    const server = super.createIOServer(port, {
      ...options,
      transports: ['websocket'],
      serveClient: false,
      maxHttpBufferSize: 16 * 1024,
      cors: { origin: (origin: string | undefined, cb: (e: Error | null, ok?: boolean) => void) => cb(null, allowed(origin)), credentials: false },
      allowRequest: (req, cb) => cb(null, allowed(req.headers.origin)),
    } as ServerOptions) as Server;
    if (this.config.REALTIME_ADAPTER === 'postgres') {
      this.pool = new Pool({ connectionString: pgConnectionString(this.config.DATABASE_URL), max: 3, application_name: 'lumio-realtime' });
      this.pool.on('error', (e) => this.log.error(`realtime database connection: ${e.message}`));
      server.adapter(createAdapter(this.pool, { errorHandler: (e) => this.log.error(`realtime adapter: ${e.message}`) }));
      this.log.log('Live updates shared across API servers (PostgreSQL adapter)');
    }
    return server;
  }

  override async dispose() {
    await super.dispose();
    await this.pool?.end().catch(() => undefined);
    this.pool = null;
  }
}
