import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { RequestIdMiddleware } from './request-id.middleware';

/** The access log must never carry query strings, bodies, tokens or patient details. */
describe('RequestIdMiddleware access log', () => {
  const run = (req: Record<string, unknown>) => {
    const logged: unknown[] = [];
    const spy = jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => void logged.push(m));
    const res = Object.assign(new EventEmitter(), { statusCode: 200, setHeader: jest.fn() });
    new RequestIdMiddleware().use({ headers: {}, method: 'GET', ...req } as never, res as never, () => undefined);
    res.emit('finish');
    spy.mockRestore();
    return { entry: logged[0] as Record<string, unknown>, res };
  };

  it('logs the path without the query string', () => {
    const { entry } = run({ originalUrl: '/api/v1/hospitals/h1/patients?q=Kamala%20Devi&phone=9876543210' });
    expect(entry.path).toBe('/api/v1/hospitals/h1/patients');
    expect(JSON.stringify(entry)).not.toMatch(/Kamala|9876543210/);
  });

  it('never logs the body or the authorization header', () => {
    const { entry } = run({ originalUrl: '/api/v1/auth/login', method: 'POST', body: { email: 'pt@x.in', password: 'secret-pass' }, headers: { authorization: 'Bearer abc.def.ghi' } });
    const text = JSON.stringify(entry);
    expect(text).not.toMatch(/secret-pass|pt@x\.in|abc\.def\.ghi/);
    expect(Object.keys(entry).sort()).toEqual(['durationMs', 'method', 'path', 'requestId', 'status', 'userId'].sort());
  });

  it.each([
    ['a normal id', 'trace-1234abcd', true],
    ['too short', 'abc', false],
    ['script', '<script>', false],
    ['newline injection', 'abcd1234\nfake: log', false],
    ['too long', 'a'.repeat(65), false],
  ])('request id: %s', (_l, incoming, kept) => {
    const { entry } = run({ originalUrl: '/x', headers: { 'x-request-id': incoming } });
    if (kept) expect(entry.requestId).toBe(incoming);
    else expect(entry.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
