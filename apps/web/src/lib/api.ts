'use client';

import type { ApiErrorBody } from '@lumio/types';
import { activeProfileId } from './profile';

/**
 * Browser → same-origin API.
 * The long-lived refresh token is in an HttpOnly cookie (scoped to /api/v1/auth) that scripts
 * cannot read; the 15-minute access token lives only in this page's memory. A reload or a new
 * tab gets a fresh access token from the cookie. Nothing about the session is kept in storage.
 */
const BASE = '/api/v1';
const SESSION_HEADERS = { 'X-Lumio-Session': 'cookie' } as const;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ path: string; message: string }>,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;

/** Called after sign-in with the access token from the response (the cookie is set by the server). */
export function setAccessToken(token: string | null): void {
  accessToken = token;
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'NETWORK_ERROR', err?.message ?? 'Something went wrong. Please try again.', err?.details as never);
  }
  return body as T;
}

let refreshing: Promise<boolean> | null = null;

/**
 * Exchanges the cookie for a new access token. Refresh tokens are single-use and a reused one ends
 * the session (theft protection), so tabs take turns through a browser lock: each one then sends
 * the cookie the previous tab just received.
 */
function refresh(): Promise<boolean> {
  const run = async () => {
    const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...SESSION_HEADERS }, body: '{}', credentials: 'same-origin' }).catch(() => null);
    if (!res?.ok) {
      accessToken = null;
      return false;
    }
    accessToken = ((await res.json()) as { accessToken: string }).accessToken;
    return true;
  };
  if (!refreshing) {
    const locked: Promise<boolean> = typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('lumio-session-refresh', () => run()).then(async (v) => Boolean(await v)) : run();
    refreshing = locked.finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/** True when there is a signed-in session (refreshing from the cookie if this page has no token yet). */
export async function ensureSession(): Promise<boolean> {
  return accessToken ? true : refresh();
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...SESSION_HEADERS };
    if (init.auth !== false && accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const profile = init.auth !== false ? activeProfileId() : null;
    if (profile) headers['X-Lumio-Profile'] = profile;
    return fetch(`${BASE}${path}`, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers,
      body: init.body ? JSON.stringify(init.body) : undefined,
      credentials: 'same-origin',
    });
  };
  let res: Response;
  try {
    res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach Lumio HMS. Check your connection and try again.');
  }
  if (res.status === 401 && init.auth !== false && (await refresh())) res = await send();
  return parse<T>(res);
}

/** Downloads a protected file with the patient's session and saves it locally. */
export async function download(path: string, fileName: string): Promise<void> {
  const profile = activeProfileId();
  const send = () => fetch(`${BASE}${path}`, { headers: { ...SESSION_HEADERS, ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(profile ? { 'X-Lumio-Profile': profile } : {}) }, credentials: 'same-origin' });
  let res = await send();
  if (res.status === 401 && (await refresh())) res = await send();
  if (!res.ok) await parse(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
