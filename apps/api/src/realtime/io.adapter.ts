import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';
import type { AppConfig } from '../common/config/env';

/** Socket.IO with the same origin allowlist as the REST API, websocket transport only. */
export class LumioIoAdapter extends IoAdapter {
  constructor(app: INestApplicationContext, private readonly config: AppConfig) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    const allowed = (origin: string | undefined) => !origin || this.config.CORS_ORIGINS.includes(origin);
    return super.createIOServer(port, {
      ...options,
      transports: ['websocket'],
      serveClient: false,
      maxHttpBufferSize: 16 * 1024,
      cors: { origin: (origin: string | undefined, cb: (e: Error | null, ok?: boolean) => void) => cb(null, allowed(origin)), credentials: false },
      allowRequest: (req, cb) => cb(null, allowed(req.headers.origin)),
    } as ServerOptions);
  }
}
