import type { ApiErrorBody, AuthTokens } from '@lumio/types';
import { OfflineCache, OfflineStatus } from '../../electron/offline-cache';
import { OfflineQueue } from '../../electron/offline-queue';

/**
 * Hospital app API client.
 * Desktop and Android: tokens are kept in memory only, so closing the app signs the user out
 * (shared workstations). The server address is configurable for testing; it defaults to production.
 *
 * Browser (built with VITE_TARGET=web, served at hms.lumiodigital.store/app): it talks to its own
 * website, and the long-lived refresh token lives in an HttpOnly staff cookie that page scripts cannot
 * read. The access token stays in memory; a page reload gets a new one from the cookie.
 */
export const isWebApp = __WEB_APP__;
const SESSION_HEADERS: Record<string, string> = isWebApp ? { 'X-Lumio-Session': 'staff-cookie' } : {};
const DEFAULT_SERVER = import.meta.env.VITE_DEFAULT_SERVER ?? 'https://hms.lumiodigital.store';
const SERVER_KEY = 'lumio.server';

export function getServer(): string {
  if (isWebApp) return window.location.origin;
  return localStorage.getItem(SERVER_KEY) ?? DEFAULT_SERVER;
}
export function setServer(url: string | null) {
  if (isWebApp) return;
  if (url && url.replace(/\/$/, '') !== DEFAULT_SERVER) localStorage.setItem(SERVER_KEY, url.replace(/\/$/, ''));
  else localStorage.removeItem(SERVER_KEY);
}
export const defaultServer = DEFAULT_SERVER;

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: Array<{ path: string; message: string }>) {
    super(message);
  }
}

let tokens: AuthTokens | null = null;

/** Offline mode: read-only copies of screens loaded this session, in memory only (see offline-cache.ts). */
const cache = new OfflineCache();
export const offlineStatus = new OfflineStatus();
/** Limited offline saving: vitals, nursing notes and doses only (see offline-queue.ts). */
export const offlineQueue = new OfflineQueue();
let queueUser: string | null = null;
let onSessionEnded: (() => void) | null = null;

export const auth = {
  set(t: AuthTokens | null) {
    tokens = t;
    if (!t) cache.clear();
  },
  get signedIn() {
    return tokens !== null;
  },
  /** For the live-update socket, which authenticates with the current access token. */
  get accessToken() {
    return tokens?.accessToken ?? null;
  },
  onEnded(fn: () => void) {
    onSessionEnded = fn;
  },
};

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  if (!tokens && !isWebApp) return false;
  const current = tokens;
  refreshing ??= fetch(`${getServer()}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...SESSION_HEADERS },
    // The browser app normally sends no token: its refresh token is in the HttpOnly cookie. A token it
    // does hold (a sign-in that returned one) is sent once and moved into the cookie by the server.
    body: JSON.stringify(current?.refreshToken ? { refreshToken: current.refreshToken } : {}),
    credentials: 'same-origin',
  })
    .then(async (r) => {
      if (!r.ok) return false;
      const t = (await r.json()) as AuthTokens;
      tokens = { ...t, refreshToken: t.refreshToken ?? '' };
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Browser app only: after a page reload, sign back in from the staff cookie. False when there is none. */
export async function restoreSession(): Promise<boolean> {
  return isWebApp ? refresh() : false;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET');
  const cacheable = init.auth !== false && OfflineCache.cacheable(method, path);
  const send = () =>
    fetch(`${getServer()}/api/v1${path}`, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: {
        'Content-Type': 'application/json',
        ...SESSION_HEADERS,
        ...(init.auth !== false && tokens ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      credentials: 'same-origin',
    });
  let res: Response;
  try {
    res = await send();
  } catch {
    const saved = cacheable ? cache.get(path) : null;
    offlineStatus.failed(saved?.at ?? null);
    if (saved) return saved.body as T;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      method === 'GET'
        ? `Cannot reach the Lumio HMS server (${getServer()}), and this screen was not opened earlier in this session. Check the connection.`
        : 'You are offline, so this was not saved. Nothing is saved while offline; try again when the connection returns.',
    );
  }
  offlineStatus.online();
  if (res.status === 401 && init.auth !== false && tokens) {
    if (await refresh()) res = await send();
    else {
      tokens = null;
      cache.clear();
      onSessionEnded?.();
    }
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (body as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${res.status})`, e?.details as never);
  }
  if (cacheable) cache.put(path, body);
  return body as T;
}

export async function checkServer(): Promise<boolean> {
  try {
    const r = await fetch(`${getServer()}/api/v1/health`, { signal: AbortSignal.timeout(5000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function authorized(path: string, init: RequestInit): Promise<Response> {
  const send = () => fetch(`${getServer()}/api/v1${path}`, { ...init, headers: { ...(init.headers ?? {}), ...(tokens ? { Authorization: `Bearer ${tokens.accessToken}` } : {}) } });
  let res: Response;
  try {
    res = await send();
  } catch {
    offlineStatus.failed(null);
    throw new ApiError(0, 'NETWORK_ERROR', `Cannot reach the Lumio HMS server (${getServer()}). Files and uploads need a connection.`);
  }
  offlineStatus.online();
  if (res.status === 401 && tokens) {
    if (await refresh()) res = await send();
    else {
      tokens = null;
      onSessionEnded?.();
    }
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details as never);
  }
  return res;
}

/** Multipart upload (one file in the "file" field). */
export async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  const res = await authorized(path, { method: 'POST', body: form });
  return (await res.json()) as T;
}

/** Downloads a protected file with the session token and saves it; nothing is exposed as a public link. */
export async function download(path: string, fileName: string): Promise<void> {
  const res = await authorized(path, { method: 'GET' });
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Whose entries this window may send (the signed-in person). */
export function setQueueUser(userId: string | null) {
  queueUser = userId;
  if (userId) void flushQueue();
}

/**
 * Saves a vitals entry, nursing note or dose. If the server cannot be reached, the entry is kept in
 * this window and sent when the connection returns; the caller is told it was queued.
 */
export async function saveNursingEntry(path: string, body: Record<string, unknown>, label: string): Promise<{ queued: boolean }> {
  const kind = OfflineQueue.kindOf('POST', path);
  if (!kind) throw new Error(`Not an offline-capable entry: ${path}`);
  const clientId = crypto.randomUUID();
  const attemptAt = Date.now();
  try {
    await api(path, { body: { ...body, clientId } });
    return { queued: false };
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 0 || !queueUser) throw e;
    // The time it was taken or written is fixed now, not when it syncs.
    offlineQueue.add({ id: clientId, kind, label, path, body: { ...OfflineQueue.stamp(kind, body, attemptAt), clientId }, userId: queueUser });
    return { queued: true };
  }
}

export function flushQueue(): Promise<void> {
  if (!queueUser || !tokens) return Promise.resolve();
  return offlineQueue.flush(queueUser, async (e) => {
    try {
      await api(e.path, { body: e.body });
      return { ok: true };
    } catch (err) {
      // Not reachable, server trouble or signed out: try later. A refusal is for the nurse to see.
      if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500 || err.status === 401 || err.status === 429) return { offline: true };
      return { rejected: err.message };
    }
  });
}

// Send waiting entries as soon as the server answers again.
offlineStatus.subscribe((s) => {
  if (!s.offline) void flushQueue();
});
