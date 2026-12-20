import { io, type Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import { JobLeaseService } from '../src/common/cluster/job-lease.service';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { pgConnectionString } from '../src/realtime/io.adapter';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser, uniq } from './helpers/factory';
import { addDays } from '../src/scheduling/time';
import { actor, openSlots, portalPatient, setupClinic, todayLocal, type Clinic } from './helpers/scheduling';

/**
 * Several API servers against one database: live updates reach clients on any server, scheduled
 * jobs run once per period across servers, and the sign-in rate limit is shared.
 */
describe('Running on several API servers (e2e)', () => {
  let a: TestContext;
  let b: TestContext;
  let c: Clinic;
  let portB: number;
  const sockets: Socket[] = [];
  const saved = { ...process.env };

  const connect = (port: number, token: string) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(`http://127.0.0.1:${port}`, { path: '/api/v1/realtime', transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
      sockets.push(s);
      s.on('ready', () => resolve(s));
      s.on('connect_error', reject);
    });
  const book = async (ctx: TestContext, patientId: string) => {
    const startAt = (await openSlots(ctx, c, addDays(todayLocal(), 2), c.doctor.staffId))[0];
    const res = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' });
    if (res.status !== 201) throw new Error(`book ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string };
  };
  const waitFor = async (check: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  };

  beforeAll(async () => {
    process.env.REALTIME_ADAPTER = 'postgres';
    process.env.RATE_LIMIT_STORE = 'postgres';
    a = await createTestApp();
    b = await createTestApp();
    await a.app.listen(0, '127.0.0.1');
    await b.app.listen(0, '127.0.0.1');
    portB = (b.app.getHttpServer().address() as AddressInfo).port;
    c = await setupClinic(a);
    await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
    await a.app.get(OutboxWorker).drain();
  });
  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
    await a.close();
    await b.close();
    process.env = saved;
  });

  describe('live updates', () => {
    it('reach a client on server B when server A publishes', async () => {
      const s = await connect(portB, c.reception.token);
      expect(await s.emitWithAck('subscribe', { hospitalId: c.hospA.id, topics: ['appointments'] })).toMatchObject({ ok: true });
      const seen: Array<{ entityId: string; type: string }> = [];
      s.on('event', (m: { entityId: string; type: string }) => seen.push(m));
      const p = await portalPatient(a);
      await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
      const appt = await book(a, p.patientId);
      await a.app.get(OutboxWorker).relay();
      expect(await waitFor(() => seen.some((m) => m.entityId === appt.id))).toBe(true);
      expect(seen.find((m) => m.entityId === appt.id)?.type).toBe('appointment.created');
    });

    it('still keep hospitals apart across servers', async () => {
      const sB = await connect(portB, c.receptionB.token);
      await sB.emitWithAck('subscribe', { hospitalId: c.hospB.id, topics: ['appointments'] });
      let leaked = false;
      sB.on('event', () => (leaked = true));
      const p = await portalPatient(a);
      await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
      await book(a, p.patientId);
      await a.app.get(OutboxWorker).relay();
      await new Promise((r) => setTimeout(r, 500));
      expect(leaked).toBe(false);
    });

    it("send a patient's notification ping to their socket on the other server only", async () => {
      const p = await portalPatient(a);
      const other = await portalPatient(a);
      await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
      const mine = await connect(portB, p.token);
      const theirs = await connect(portB, other.token);
      let got = false;
      let leaked = false;
      mine.on('notification', () => (got = true));
      theirs.on('notification', () => (leaked = true));
      await book(a, p.patientId);
      await a.app.get(OutboxWorker).relay();
      expect(await waitFor(() => got)).toBe(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(leaked).toBe(false);
    });

    it("drop a revoked session's socket on whichever server holds it", async () => {
      const u = await actor(a, await createUser(a.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] }));
      await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
      const s = await connect(portB, u.token);
      let closed = false;
      s.once('disconnect', () => (closed = true));
      await a.prisma.session.updateMany({ where: { userId: u.user.id }, data: { revokedAt: new Date() } });
      // Server A's sweep only looks at its own sockets; B's sweep drops it.
      await a.app.get(OutboxWorker).runJob({ name: 'socket-revocation', everyMs: 60_000, perInstance: true, run: () => a.app.get(OutboxWorker)['realtime'].sweepRevoked() });
      await new Promise((r) => setTimeout(r, 200));
      expect(closed).toBe(false);
      await b.app.get(OutboxWorker)['realtime'].sweepRevoked();
      expect(await waitFor(() => closed)).toBe(true);
    });
  });

  describe('scheduled jobs', () => {
    it('run on one server per period, and another server takes over when the lease lapses', async () => {
      const name = `test-lease-${uniq()}`;
      let runs = 0;
      const job = { name, everyMs: 1000, run: async () => void runs++ };
      const wa = a.app.get(OutboxWorker);
      const wb = b.app.get(OutboxWorker);
      expect(await wa.scheduledRun(job)).toBe('ran');
      expect(await wb.scheduledRun(job)).toBe('skipped');
      expect(await wb.scheduledRun(job)).toBe('skipped');
      expect(runs).toBe(1);
      await new Promise((r) => setTimeout(r, 1150)); // lease: 90% of the period, at least 1 s
      expect(await wb.scheduledRun(job)).toBe('ran');
      expect(await wa.scheduledRun(job)).toBe('skipped');
      expect(runs).toBe(2);
    });

    it('two servers racing for the same lease: exactly one wins', async () => {
      const leases = a.app.get(JobLeaseService);
      const name = `test-race-${uniq()}`;
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => leases.acquire(name, 10_000, `server-${i}`)));
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('per-server jobs run on every server', async () => {
      let runs = 0;
      const job = { name: `test-local-${uniq()}`, everyMs: 60_000, perInstance: true, run: async () => void runs++ };
      expect(await a.app.get(OutboxWorker).scheduledRun(job)).toBe('ran');
      expect(await b.app.get(OutboxWorker).scheduledRun(job)).toBe('ran');
      expect(runs).toBe(2);
    });

    it("a job's last run is visible from every server's readiness check", async () => {
      const name = `test-shared-${uniq()}`;
      await a.app.get(OutboxWorker).runJob({ name, everyMs: 60_000, run: async () => { throw new Error('broken'); } });
      const ready = await b.http().get(`${API}/health/ready`).expect(200);
      expect(ready.body.jobs[name]).toMatchObject({ ok: false, lastRunAt: expect.any(String), server: expect.any(String) });
    });
  });

  describe('sign-in rate limit', () => {
    it('is shared: attempts spread over both servers still hit the limit', async () => {
      process.env.THROTTLE_AUTH_PER_MINUTE = '4';
      const a2 = await createTestApp();
      const b2 = await createTestApp();
      try {
        await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
        const tryLogin = (ctx: TestContext) => ctx.http().post(`${API}/auth/login`).send({ email: `nobody-${uniq()}@lumio.test`, password: 'wrong-password-123' });
        const statuses: number[] = [];
        for (const ctx of [a2, b2, a2, b2, a2, b2]) statuses.push((await tryLogin(ctx)).status);
        expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
        expect(statuses.slice(4)).toEqual([429, 429]);
        const row = await a.prisma.rateLimitHit.findFirst({ where: { key: { startsWith: 'auth:' } } });
        expect(row?.blockedUntil).toBeTruthy();
      } finally {
        await a2.close();
        await b2.close();
        process.env.THROTTLE_AUTH_PER_MINUTE = saved.THROTTLE_AUTH_PER_MINUTE;
        await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
      }
    });

    it('expired counters are cleaned up', async () => {
      await a.prisma.rateLimitHit.create({ data: { key: `auth:old-${uniq()}`, hits: 3, expiresAt: new Date(Date.now() - 60_000) } });
      await a.prisma.rateLimitHit.create({ data: { key: `auth:new-${uniq()}`, hits: 3, expiresAt: new Date(Date.now() + 60_000) } });
      await a.app.get(OutboxWorker).runJob({ name: 'rate-limit-cleanup', everyMs: 600_000, run: () => a.app.get(OutboxWorker)['throttleStore'].cleanup() });
      const left = await a.prisma.rateLimitHit.findMany({ select: { key: true } });
      expect(left.map((r) => r.key.split('-')[0])).toEqual(['auth:new']);
      await a.prisma.$executeRaw`DELETE FROM rate_limit_hits`;
    });
  });

  it('node-postgres gets DATABASE_URL without Prisma-only parameters', () => {
    expect(pgConnectionString('postgresql://u:p@db:5432/lumio?schema=public&connection_limit=5&sslmode=require')).toBe('postgresql://u:p@db:5432/lumio?sslmode=require');
    expect(pgConnectionString('postgresql://u:p@db:5432/lumio?schema=public')).toBe('postgresql://u:p@db:5432/lumio');
  });
});
