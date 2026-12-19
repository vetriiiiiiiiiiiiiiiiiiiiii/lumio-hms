'use client';

import type { ApiErrorBody, AuthTokens } from '@lumio/types';

/** Browser → same-origin API. Tokens live in sessionStorage for this prototype (see docs/PROGRESS.md). */
const STORAGE_KEY = 'lumio.patient.session';
const BASE = '/api/v1';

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

export function getSession(): AuthTokens | null {
  if (typeof window === 'undefined') return null;
  const raw = window.sessionStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as AuthTokens) : null;
}

export function setSession(tokens: AuthTokens | null): void {
  if (tokens) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  else window.sessionStorage.removeItem(STORAGE_KEY);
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

async function refresh(): Promise<boolean> {
  const session = getSession();
  if (!session) return false;
  refreshing ??= fetch(`${BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) {
        setSession(null);
        return false;
      }
      setSession((await res.json()) as AuthTokens);
      return true;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const session = getSession();
    if (init.auth !== false && session) headers.Authorization = `Bearer ${session.accessToken}`;
    return fetch(`${BASE}${path}`, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers,
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  };
  let res: Response;
  try {
    res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach Lumio HMS. Check your connection and try again.');
  }
  if (res.status === 401 && init.auth !== false && getSession() && (await refresh())) res = await send();
  return parse<T>(res);
}

/** Downloads a protected file with the patient's session and saves it locally. */
export async function download(path: string, fileName: string): Promise<void> {
  const send = () => {
    const session = getSession();
    return fetch(`${BASE}${path}`, { headers: session ? { Authorization: `Bearer ${session.accessToken}` } : {} });
  };
  let res = await send();
  if (res.status === 401 && getSession() && (await refresh())) res = await send();
  if (!res.ok) await parse(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
