import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HospitalSettingsService } from '../src/admin/hospital-settings.service';
import { ErrorReporter } from '../src/common/monitoring/error-reporter.service';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, type Clinic } from './helpers/scheduling';

/** A stand-in Sentry server: records every envelope the API sends. */
async function fakeSentry() {
  const received: Array<{ auth: string | undefined; body: string; path: string | undefined }> = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ auth: req.headers['x-sentry-auth'] as string | undefined, body, path: req.url });
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { received, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const eventsOf = (received: Array<{ body: string }>) => received.map((r) => JSON.parse(r.body.split('\n')[2]!));

describe('Monitoring (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let sentry: Awaited<ReturnType<typeof fakeSentry>>;
  const saved = { dsn: process.env.SENTRY_DSN, max: process.env.SENTRY_MAX_EVENTS_PER_MINUTE, release: process.env.APP_RELEASE };

  beforeAll(async () => {
    sentry = await fakeSentry();
    process.env.SENTRY_DSN = `http://testkey@127.0.0.1:${sentry.port}/7`;
    process.env.SENTRY_MAX_EVENTS_PER_MINUTE = '3';
    process.env.APP_RELEASE = 'test-release-1';
    ctx = await createTestApp();
    c = await setupClinic(ctx);
  });
  afterAll(async () => {
    process.env.SENTRY_DSN = saved.dsn;
    process.env.SENTRY_MAX_EVENTS_PER_MINUTE = saved.max;
    process.env.APP_RELEASE = saved.release;
    await ctx.close();
    await sentry.close();
  });
  beforeEach(() => {
    sentry.received.length = 0;
    (ctx.app.get(ErrorReporter) as unknown as { window: { start: number; sent: number } }).window = { start: 0, sent: 0 };
  });

  it('turns an unexpected error into a plain 500 for the caller', async () => {
    const spy = jest.spyOn(ctx.app.get(HospitalSettingsService), 'get').mockRejectedValueOnce(new Error('lookup failed for asha.k@example.in phone 9876543210 LUM-P-000042'));
    const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/settings`).set(c.admin.auth()).expect(500);
    spy.mockRestore();
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', statusCode: 500, requestId: expect.any(String) });
    expect(JSON.stringify(res.body)).not.toMatch(/asha|9876543210|LUM-P|stack/);

    await settle();
    const row = await ctx.prisma.systemError.findFirstOrThrow({ where: { requestId: res.body.error.requestId } });
    expect(row).toMatchObject({ source: 'api', code: 'INTERNAL_ERROR' });
    expect(row.message).toContain('lookup failed');
    expect(row.message).not.toMatch(/asha|9876543210|LUM-P-000042/);

    expect(sentry.received).toHaveLength(1);
    expect(sentry.received[0]!.path).toBe('/api/7/envelope/');
    expect(sentry.received[0]!.auth).toContain('sentry_key=testkey');
    expect(sentry.received[0]!.body).not.toMatch(/asha|9876543210|LUM-P-000042|Bearer|authorization/i);
    const [event] = eventsOf(sentry.received);
    expect(event).toMatchObject({ release: 'test-release-1', environment: 'test', tags: { source: 'api', code: 'INTERNAL_ERROR', method: 'GET', route: expect.stringContaining(':hospitalId') }, extra: { requestId: res.body.error.requestId } });
    expect(event.tags.route).not.toContain(c.hospA.id);
  });

  it('does not report expected errors (4xx)', async () => {
    await ctx.http().get(`${API}/hospitals/${c.hospA.id}/settings`).expect(401);
    await ctx.http().get(`${API}/hospitals/${c.hospB.id}/settings`).set(c.reception.auth()).expect(403);
    await ctx.http().post(`${API}/auth/login`).send({ email: 'x' }).expect(400);
    await settle();
    expect(sentry.received).toHaveLength(0);
  });

  it('limits how many events go to Sentry per minute, but keeps every database row', async () => {
    const reporter = ctx.app.get(ErrorReporter);
    const before = await ctx.prisma.systemError.count({ where: { code: 'FLOOD_TEST' } });
    for (let i = 0; i < 6; i++) reporter.report({ source: 'job', code: 'FLOOD_TEST', error: new Error(`flood ${i}`) });
    await settle(300);
    expect(sentry.received).toHaveLength(3);
    expect(await ctx.prisma.systemError.count({ where: { code: 'FLOOD_TEST' } })).toBe(before + 6);
  });

  it('records failed background jobs and when each job last ran', async () => {
    const worker = ctx.app.get(OutboxWorker);
    await worker.runJob({ name: 'test-ok', everyMs: 60_000, run: async () => undefined });
    await worker.runJob({ name: 'test-broken', everyMs: 60_000, run: async () => { throw new Error('job broke for ravi@x.in'); } });
    await settle();
    expect(worker.lastRun.get('test-ok')).toMatchObject({ ok: true });
    expect(worker.lastRun.get('test-broken')).toMatchObject({ ok: false });
    const row = await ctx.prisma.systemError.findFirstOrThrow({ where: { code: 'JOB_FAILED:test-broken' }, orderBy: { occurredAt: 'desc' } });
    expect(row.source).toBe('job');
    expect(row.message).not.toContain('ravi@x.in');
    expect(eventsOf(sentry.received).map((e) => e.tags.code)).toContain('JOB_FAILED:test-broken');

    const ready = await ctx.http().get(`${API}/health/ready`).expect(200);
    expect(ready.body.jobs['test-broken']).toMatchObject({ ok: false, lastRunAt: expect.any(String) });
  });

  it('shows the error on the platform errors page, scrubbed', async () => {
    const pa = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
    const res = await ctx.http().get(`${API}/platform/errors`).query({ source: 'job' }).set(pa.auth()).expect(200);
    expect(res.body.map((e: { code: string }) => e.code)).toContain('JOB_FAILED:test-broken');
    expect(JSON.stringify(res.body)).not.toContain('ravi@x.in');
  });

  describe('readiness check', () => {
    it('reports database, worker, outbox, release and uptime without personal data', async () => {
      const res = await ctx.http().get(`${API}/health/ready`).expect(200);
      expect(res.body).toMatchObject({
        status: 'ok',
        checks: { database: 'ok', worker: 'disabled', outbox: 'ok' },
        outbox: { pending: expect.any(Number), failed: expect.any(Number) },
        release: 'test-release-1',
        uptimeSeconds: expect.any(Number),
      });
      expect(JSON.stringify(res.body)).not.toMatch(/patient|email|phone/i);
    });

    it('reports an outbox backlog as degraded while still answering 200', async () => {
      const ev = await ctx.prisma.transactionalOutbox.create({ data: { eventType: 'test.backlog', aggregateType: 'Test', aggregateId: c.hospA.id, hospitalId: c.hospA.id, payload: {}, status: 'PENDING', createdAt: new Date(Date.now() - 20 * 60_000), availableAt: new Date(Date.now() + 3600_000) } });
      const res = await ctx.http().get(`${API}/health/ready`).expect(200);
      expect(res.body.status).toBe('degraded');
      expect(res.body.checks.outbox).toBe('backlog');
      expect(res.body.outbox.oldestPendingSeconds).toBeGreaterThanOrEqual(1200);
      await ctx.prisma.transactionalOutbox.update({ where: { id: ev.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
      expect((await ctx.http().get(`${API}/health/ready`)).body.checks.outbox).toBe('ok');
    });

    it('answers 503 when the database is unreachable', async () => {
      const prisma = ctx.app.get((await import('../src/common/prisma/prisma.service')).PrismaService);
      const spy = jest.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('connection refused'));
      const res = await ctx.http().get(`${API}/health/ready`).expect(503);
      spy.mockRestore();
      expect(res.body).toMatchObject({ status: 'unavailable', checks: { database: 'unavailable' } });
    });
  });
});
