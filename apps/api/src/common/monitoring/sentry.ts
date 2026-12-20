import { randomUUID } from 'node:crypto';
import { scrubStack, scrubText } from './scrub';

export interface SentryDsn { endpoint: string; publicKey: string; host: string; projectId: string }

/** https://<publicKey>@<host>/<projectId> → envelope endpoint. Returns undefined for an invalid DSN. */
export function parseDsn(dsn: string | undefined): SentryDsn | undefined {
  if (!dsn) return undefined;
  try {
    const u = new URL(dsn);
    const projectId = u.pathname.replace(/^\/+|\/+$/g, '');
    if (!u.username || !/^\d+$/.test(projectId) || !/^https?:$/.test(u.protocol)) return undefined;
    return { endpoint: `${u.protocol}//${u.host}/api/${projectId}/envelope/`, publicKey: u.username, host: u.host, projectId };
  } catch {
    return undefined;
  }
}

export interface ErrorEvent {
  source: string;
  code: string;
  message: string;
  errorName?: string;
  stack?: string;
  requestId?: string;
  /** Route pattern such as /hospitals/:hospitalId/patients (never the real URL). */
  route?: string;
  method?: string;
}

/** A Sentry envelope with one scrubbed event. No user, request body, query, headers or IP. */
export function buildEnvelope(dsn: SentryDsn, e: ErrorEvent, env: { environment: string; release?: string }, now = new Date()): string {
  const eventId = randomUUID().replace(/-/g, '');
  const event = {
    event_id: eventId,
    timestamp: now.toISOString(),
    platform: 'node',
    level: 'error',
    logger: e.source,
    environment: env.environment,
    ...(env.release ? { release: env.release } : {}),
    server_name: 'lumio-hms-api',
    tags: { source: e.source, code: e.code, ...(e.method ? { method: e.method } : {}), ...(e.route ? { route: e.route } : {}) },
    ...(e.requestId ? { contexts: { trace: { trace_id: e.requestId.replace(/-/g, '').padEnd(32, '0').slice(0, 32), span_id: eventId.slice(0, 16) } }, extra: { requestId: e.requestId } } : {}),
    exception: { values: [{ type: e.errorName ?? 'Error', value: scrubText(e.message), ...(e.stack ? { stacktrace: { frames: framesFrom(e.stack) } } : {}) }] },
  };
  return [
    JSON.stringify({ event_id: eventId, sent_at: now.toISOString(), dsn: `https://${dsn.publicKey}@${dsn.host}/${dsn.projectId}` }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');
}

function framesFrom(stack: string) {
  const clean = scrubStack(stack) ?? '';
  return clean
    .split('\n')
    .slice(1)
    .map((l) => {
      const m = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(l.trim());
      return m ? { function: m[1] ?? '?', filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2]!.includes('node_modules') } : { function: l.trim() };
    })
    .reverse(); // Sentry wants the innermost frame last
}

export function authHeader(dsn: SentryDsn): string {
  return `Sentry sentry_version=7, sentry_client=lumio-hms/1.0, sentry_key=${dsn.publicKey}`;
}
