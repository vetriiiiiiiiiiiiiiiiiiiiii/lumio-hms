/**
 * ABDM gateway (HIE-CM) client and inbound-call verification.
 *
 * Paths and headers follow NHA's own v3 sample integration (github.com/NHA-ABDM/ABDM-wrapper,
 * application-v3.properties and GatewayURL.java): a client-credentials session at
 * /gateway/v3/sessions, then every call carries Authorization, X-CM-ID, REQUEST-ID and TIMESTAMP.
 * They have not been tried against the live sandbox from here: confirm them in the sandbox.
 */
import { createPublicKey, randomUUID, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

export const OUTBOUND = {
  session: '/gateway/v3/sessions',
  onDiscover: '/user-initiated-linking/v3/patient/care-context/on-discover',
  onLinkInit: '/user-initiated-linking/v3/link/care-context/on-init',
  onLinkConfirm: '/user-initiated-linking/v3/link/care-context/on-confirm',
  onConsentNotify: '/consent/v3/request/hip/on-notify',
  onHealthInformationRequest: '/data-flow/v3/health-information/hip/on-request',
  healthInformationNotify: '/data-flow/v3/health-information/notify',
  generateLinkToken: '/v3/token/generate-token',
  addCareContexts: '/hip/v3/link/carecontext',
} as const;

/** Paths the gateway calls on us (mounted under /api/v1/abdm). */
export const INBOUND = {
  discover: '/api/v3/hip/patient/care-context/discover',
  linkInit: '/api/v3/hip/link/care-context/init',
  linkConfirm: '/api/v3/hip/link/care-context/confirm',
  consentNotify: '/api/v3/consent/request/hip/notify',
  healthInformationRequest: '/api/v3/hip/health-information/request',
  onGenerateToken: '/api/v3/hip/token/on-generate-token',
  onAddCareContext: '/api/v3/link/on_carecontext',
} as const;
export type InboundKind = keyof typeof INBOUND;

export class GatewayError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface GatewayOptions {
  baseUrl?: string;
  clientId?: string;
  clientSecret?: string;
  cmId: string;
  timeoutMs?: number;
}

export class AbdmGateway {
  private token?: { value: string; until: number };

  constructor(private readonly o: GatewayOptions) {}

  get configured(): boolean {
    return Boolean(this.o.baseUrl && this.o.clientId && this.o.clientSecret);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { 'Content-Type': 'application/json', 'X-CM-ID': this.o.cmId, 'REQUEST-ID': randomUUID(), TIMESTAMP: new Date().toISOString(), ...extra };
  }

  private async session(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const res = await fetch(`${this.o.baseUrl}${OUTBOUND.session}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ clientId: this.o.clientId, clientSecret: this.o.clientSecret, grantType: 'client_credentials' }),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
    });
    if (!res.ok) throw new GatewayError(`ABDM session refused (${res.status})`, res.status);
    const body = (await res.json()) as { accessToken?: string; expiresIn?: number };
    if (!body.accessToken) throw new GatewayError('ABDM session answer had no accessToken');
    // Refresh a minute early; the sample code refreshes its 20-minute tokens every 15.
    this.token = { value: body.accessToken, until: Date.now() + Math.max(60, (body.expiresIn ?? 1200) - 60) * 1000 };
    return this.token.value;
  }

  /** POSTs to the gateway. Returns the REQUEST-ID sent, which the gateway's callback echoes. */
  async post(path: string, body: unknown, extra: Record<string, string> = {}): Promise<string> {
    if (!this.configured) throw new GatewayError('ABDM is not connected');
    const send = async () => {
      const headers = this.headers({ Authorization: `Bearer ${await this.session()}`, ...extra });
      const res = await fetch(`${this.o.baseUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000) });
      return { res, requestId: headers['REQUEST-ID']! };
    };
    let { res, requestId } = await send();
    if (res.status === 401) {
      this.token = undefined;
      ({ res, requestId } = await send());
    }
    if (!res.ok) throw new GatewayError(`ABDM gateway answered ${res.status} for ${path}`, res.status);
    return requestId;
  }
}

/** Verifies the gateway's signed bearer token on calls into Lumio, against its published JWKS. */
export class GatewayTokenVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;

  constructor(private readonly jwksUrl: string | undefined, private readonly clockSkewSec = 60) {}

  get configured(): boolean {
    return Boolean(this.jwksUrl);
  }

  private async refresh(force = false) {
    if (!this.jwksUrl) return;
    if (!force && Date.now() - this.fetchedAt < 60 * 60_000 && this.keys.size) return;
    if (force && Date.now() - this.fetchedAt < 30_000) return; // an unknown kid cannot make us hammer the gateway
    const res = await fetch(this.jwksUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new GatewayError(`ABDM certificates unavailable (${res.status})`);
    const body = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
    const next = new Map<string, KeyObject>();
    for (const k of body.keys ?? []) {
      if (k.kty !== 'RSA') continue;
      try {
        next.set(k.kid ?? '', createPublicKey({ key: k, format: 'jwk' }));
      } catch {
        /* skip a key we cannot read */
      }
    }
    this.keys = next;
    this.fetchedAt = Date.now();
  }

  /** Returns the token's claims, or throws. */
  async verify(authorization: string | undefined): Promise<Record<string, unknown>> {
    if (!this.jwksUrl) throw new GatewayError('ABDM gateway keys are not configured');
    const m = /^Bearer\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization ?? '');
    if (!m) throw new GatewayError('missing gateway token');
    const [, h, p, s] = m as unknown as [string, string, string, string];
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    } catch {
      throw new GatewayError('malformed gateway token');
    }
    const alg = { RS256: 'RSA-SHA256', RS384: 'RSA-SHA384', RS512: 'RSA-SHA512' }[header.alg ?? ''];
    if (!alg) throw new GatewayError('unsupported gateway token algorithm');
    await this.refresh();
    let key = this.keys.get(header.kid ?? '') ?? (header.kid ? undefined : [...this.keys.values()][0]);
    if (!key) {
      await this.refresh(true);
      key = this.keys.get(header.kid ?? '');
    }
    if (!key || !verify(alg, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) throw new GatewayError('gateway token signature is not valid');
    const now = Date.now() / 1000;
    if (typeof claims.exp !== 'number' || claims.exp + this.clockSkewSec < now) throw new GatewayError('gateway token has expired');
    if (typeof claims.nbf === 'number' && claims.nbf - this.clockSkewSec > now) throw new GatewayError('gateway token is not valid yet');
    return claims;
  }
}

/** Reads a JWT's claims without verifying it (for the link token ABDM hands us, which we only pass back). */
export function unverifiedClaims(token: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}
