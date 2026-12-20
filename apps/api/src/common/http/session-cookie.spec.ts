import { readSessionCookie, setSessionCookie, clearSessionCookie } from './session-cookie';
import type { AppConfig } from '../config/env';

const cfg = (NODE_ENV: 'production' | 'development') => ({ NODE_ENV, REFRESH_TOKEN_TTL_DAYS: 30 }) as AppConfig;
const fakeRes = () => {
  const calls: Array<{ name: string; value?: string; opts: Record<string, unknown> }> = [];
  return { calls, cookie: (name: string, value: string, opts: Record<string, unknown>) => calls.push({ name, value, opts }), clearCookie: (name: string, opts: Record<string, unknown>) => calls.push({ name, opts }) };
};

describe('session cookie', () => {
  it('is Secure, HttpOnly and SameSite=Strict in production', () => {
    const res = fakeRes();
    setSessionCookie(res as never, 'a'.repeat(40), cfg('production'));
    expect(res.calls[0]).toMatchObject({ name: 'lumio_rt', opts: { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1/auth', maxAge: 30 * 86_400_000 } });
  });
  it('is not Secure in development (http://localhost)', () => {
    const res = fakeRes();
    setSessionCookie(res as never, 'a'.repeat(40), cfg('development'));
    expect(res.calls[0]!.opts.secure).toBe(false);
  });
  it('clears with the same path and flags', () => {
    const res = fakeRes();
    clearSessionCookie(res as never, cfg('production'));
    expect(res.calls[0]).toMatchObject({ name: 'lumio_rt', opts: { path: '/api/v1/auth', secure: true, httpOnly: true } });
  });
  it.each([
    ['lumio_rt=abcdefghijklmnopqrstuvwxyz', 'abcdefghijklmnopqrstuvwxyz'],
    ['a=1; lumio_rt=abcdefghijklmnopqrstu_-XYZ; b=2', 'abcdefghijklmnopqrstu_-XYZ'],
    ['lumio_rt_other=abcdefghijklmnopqrstuvwxyz', undefined],
    ['lumio_rt=short', undefined],
    ['lumio_rt=has%20space%20inside%20it%20ok', undefined],
    [undefined, undefined],
  ])('reads %j', (header, expected) => {
    expect(readSessionCookie({ headers: { cookie: header } } as never)).toBe(expected);
  });
});
