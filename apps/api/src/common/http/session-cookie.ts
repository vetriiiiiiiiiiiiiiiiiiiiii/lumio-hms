import type { Request, Response } from 'express';
import type { AppConfig } from '../config/env';
import { Errors } from './app-exception';

/**
 * Cookie sessions for the patient website. The long-lived refresh token is kept in an HttpOnly
 * cookie scoped to /api/v1/auth, so page scripts can never read it; the short-lived access token
 * stays in the page's memory. Apps (desktop, Android) keep using tokens in the response body.
 *
 * The hospital app opened in a browser (hms.lumiodigital.store/app) does the same with
 * `X-Lumio-Session: staff-cookie` and its own cookie, so a staff sign-in and a patient sign-in in one
 * browser never replace each other.
 *
 * A request opts in with the header `X-Lumio-Session: cookie`. That custom header cannot be sent
 * cross-site without a CORS preflight, which only allow-listed origins pass; together with
 * SameSite=Strict and an Origin check on refresh, this is the CSRF protection.
 */
export const SESSION_COOKIE = 'lumio_rt';
export const STAFF_SESSION_COOKIE = 'lumio_srt';
export const SESSION_COOKIE_PATH = '/api/v1/auth';
export const SESSION_MODE_HEADER = 'x-lumio-session';

export function wantsCookie(req: Request): boolean {
  const mode = req.headers[SESSION_MODE_HEADER];
  return mode === 'cookie' || mode === 'staff-cookie';
}

/** Which cookie this request's session lives in: the patient website's or the browser hospital app's. */
export function cookieName(req: Request): string {
  return req.headers[SESSION_MODE_HEADER] === 'staff-cookie' ? STAFF_SESSION_COOKIE : SESSION_COOKIE;
}

export function readSessionCookie(req: Request): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const name = cookieName(req);
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const v = decodeURIComponent(part.slice(i + 1).trim());
      return /^[A-Za-z0-9_-]{20,200}$/.test(v) ? v : undefined;
    }
  }
  return undefined;
}

const secure = (config: AppConfig) => config.NODE_ENV === 'production';

export function setSessionCookie(res: Response, token: string, config: AppConfig, name = SESSION_COOKIE): void {
  res.cookie(name, token, {
    httpOnly: true,
    secure: secure(config),
    sameSite: 'strict',
    path: SESSION_COOKIE_PATH,
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
}

export function clearSessionCookie(res: Response, config: AppConfig, name = SESSION_COOKIE): void {
  res.clearCookie(name, { httpOnly: true, secure: secure(config), sameSite: 'strict', path: SESSION_COOKIE_PATH });
}

/** A cookie refresh must come from the patient website itself. */
export function assertWebsiteOrigin(req: Request, config: AppConfig): void {
  const origin = req.headers.origin;
  if (!origin || origin !== new URL(config.PUBLIC_PORTAL_URL).origin) throw Errors.forbidden('This request must come from the Lumio HMS website', 'ORIGIN_NOT_ALLOWED');
}

/** In cookie mode, the refresh token goes into the cookie and is removed from the JSON body. */
export function deliverTokens<T extends object>(req: Request, res: Response, config: AppConfig, body: T): T {
  if (!wantsCookie(req) || !('refreshToken' in body) || typeof body.refreshToken !== 'string') return body;
  setSessionCookie(res, body.refreshToken, config, cookieName(req));
  const { refreshToken: _omit, ...rest } = body as T & { refreshToken: string };
  return { ...rest, sessionCookie: true } as unknown as T;
}
