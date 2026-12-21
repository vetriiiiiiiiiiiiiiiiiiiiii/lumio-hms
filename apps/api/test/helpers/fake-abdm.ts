import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Gateway messages are loose JSON; the tests read fields directly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

export interface Call { path: string; headers: IncomingHttpHeaders; body: Json }

/**
 * A stand-in for the ABDM gateway (sessions, JWKS, the on-* callbacks it receives), an HIU's
 * data-push endpoint, and MSG91 (for the linking code). It signs the tokens the "gateway" sends
 * into Lumio with its own RSA key, published at /certs.
 */
export class FakeAbdm {
  private server?: Server;
  private readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly calls: Call[] = [];
  readonly sms: Array<{ mobile: string; otp: string; template: string }> = [];
  readonly pushes: Array<Json> = [];
  sessions = 0;
  failNext: Record<string, number> = {};
  pushStatus = 202;
  base = '';

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const path = (req.url ?? '').split('?')[0]!;
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        const send = (status: number, json?: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(json === undefined ? '' : JSON.stringify(json));
        };
        if (req.method === 'GET' && path === '/certs') return send(200, { keys: [{ ...this.keys.publicKey.export({ format: 'jwk' }), kid: 'gw1', alg: 'RS256', use: 'sig' }] });
        if (path === '/gw/gateway/v3/sessions') {
          this.sessions++;
          if (body.clientId !== 'lumio-test-client' || body.clientSecret !== 'lumio-test-secret') return send(401, { error: 'bad client' });
          return send(200, { accessToken: `gw-session-${this.sessions}`, expiresIn: 1200 });
        }
        if (path === '/msg91/api/v5/flow') {
          const r = body.recipients[0];
          this.sms.push({ mobile: r.mobiles, otp: r.var1, template: body.template_id });
          return send(200, { type: 'success', message: randomUUID() });
        }
        if (path === '/hiu/push') {
          this.pushes.push(body);
          return send(this.pushStatus, {});
        }
        if (path.startsWith('/gw/')) {
          const p = path.slice(3);
          if ((this.failNext[p] ?? 0) > 0) {
            this.failNext[p]!--;
            return send(500, { error: 'gateway down' });
          }
          if (req.headers.authorization !== `Bearer gw-session-${this.sessions}`) return send(401, { error: 'no session' });
          this.calls.push({ path: p, headers: req.headers, body });
          return send(202);
        }
        send(404, {});
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this.base;
  }

  stop() {
    return new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  /** A token as the gateway would sign it for a call into Lumio. */
  sign(over: Record<string, unknown> = {}, key = this.keys.privateKey, kid = 'gw1'): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = enc({ alg: 'RS256', typ: 'JWT', kid });
    const now = Math.floor(Date.now() / 1000);
    const claims = enc({ iss: 'https://gateway.test', iat: now, exp: now + 300, clientId: 'gateway', ...over });
    const s = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key).toString('base64url');
    return `${head}.${claims}.${s}`;
  }

  /** Waits for the gateway to receive a call on `path` matching `pick`. */
  async next(path: string, pick: (c: Call) => boolean = () => true, ms = 8000): Promise<Call> {
    const until = Date.now() + ms;
    for (;;) {
      const c = this.calls.find((x) => x.path === path && pick(x));
      if (c) return c;
      if (Date.now() > until) throw new Error(`gateway got no ${path} (got: ${this.calls.map((x) => x.path).join(', ') || 'nothing'})`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  async waitPush(n: number, ms = 8000) {
    const until = Date.now() + ms;
    while (this.pushes.length < n) {
      if (Date.now() > until) throw new Error('no data push arrived');
      await new Promise((r) => setTimeout(r, 25));
    }
    return this.pushes[n - 1]!;
  }
}
