import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OutboundVoiceProvider } from '../src/notifications/channels';
import { ExotelVoiceProvider } from '../src/notifications/exotel-voice.provider';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { openSlots, portalPatient, setupClinic, tomorrowLocal, type Clinic } from './helpers/scheduling';

describe('Reminder calls through Exotel (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let server: Server;
  let provider: ExotelVoiceProvider;
  const seen: Array<{ path: string; headers: IncomingHttpHeaders; form: URLSearchParams }> = [];
  let answer = 200;
  const KEYS = ['TELEPHONY_PROVIDER', 'EXOTEL_ACCOUNT_SID', 'EXOTEL_API_KEY', 'EXOTEL_API_TOKEN', 'EXOTEL_API_URL', 'EXOTEL_OUTBOUND_FLOWS', 'VOICE_BRIDGE_TOKEN'];
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d: Buffer) => chunks.push(d));
      req.on('end', () => {
        seen.push({ path: req.url!, headers: req.headers, form: new URLSearchParams(Buffer.concat(chunks).toString()) });
        res.writeHead(answer, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer === 200 ? { Call: { Sid: `exo-call-${seen.length}`, Status: 'in-progress' } } : { RestException: { Message: 'Invalid CallerId' } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    for (const k of KEYS) saved[k] = process.env[k];
    // The flow map needs the hospital id, so the app starts after the clinic exists (second app below).
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    await ctx.close();
    Object.assign(process.env, {
      TELEPHONY_PROVIDER: 'exotel', EXOTEL_ACCOUNT_SID: 'lumiotest1', EXOTEL_API_KEY: 'exo-key', EXOTEL_API_TOKEN: 'exo-token',
      EXOTEL_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, EXOTEL_OUTBOUND_FLOWS: `${c.hospA.id}=778899`, VOICE_BRIDGE_TOKEN: 'b'.repeat(40),
    });
    ctx = await createTestApp();
    provider = ctx.app.get(OutboundVoiceProvider) as ExotelVoiceProvider;
    await ctx.http().put(`${API}/hospitals/${c.hospA.id}/voice/config`).set(c.admin.auth()).send({ enabled: true, phoneNumber: '+914440001111', transferNumber: '+914440002222', outboundRemindersEnabled: true }).expect(200);
  });
  afterAll(async () => {
    await ctx.close();
    await new Promise((r) => server.close(r));
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  /** A booked appointment for tomorrow whose 24-hour reminder call is queued and then sent. */
  async function reminder() {
    const p = await portalPatient(ctx);
    await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'VOICE', enabled: true }] }).expect(200);
    const slot = (await openSlots(ctx, c, tomorrowLocal(), c.doctor.staffId))[0]!;
    await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: p.patientId, doctorStaffId: c.doctor.staffId, startAt: slot, source: 'PHONE' }).expect(201);
    const worker = ctx.app.get(OutboxWorker);
    await worker['notifications'].sweepReminders(new Date(new Date(slot).getTime() - 24 * 3600_000));
    await worker.drain();
    return ctx.prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'VOICE', notification: { patientId: p.patientId } } });
  }
  const at = (hourIst: number) => () => new Date(Date.UTC(2026, 11, 21, hourIst - 5, 30));

  it('reports the phone line as connected', async () => {
    const r = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/voice/config`).set(c.admin.auth()).expect(200);
    expect(r.body.connection).toMatchObject({ telephonyProvider: 'exotel', bridgeConfigured: true, connected: true });
  });

  it("asks Exotel to ring the patient into the hospital's reminder flow", async () => {
    provider.now = at(11);
    seen.length = 0;
    const d = await reminder();
    expect(d).toMatchObject({ status: 'SENT', providerMessageId: expect.stringMatching(/^exo-call-/) });
    const r = seen[0]!;
    expect(r.path).toBe('/v1/Accounts/lumiotest1/Calls/connect.json');
    expect(r.headers.authorization).toBe(`Basic ${Buffer.from('exo-key:exo-token').toString('base64')}`);
    expect(r.form.get('From')).toMatch(/^\+91\d{10}$/);
    expect(r.form.get('CallerId')).toBe('+914440001111');
    expect(r.form.get('Url')).toBe('http://my.exotel.com/lumiotest1/exoml/start_voice/778899');
    const custom = JSON.parse(r.form.get('CustomField')!);
    expect(custom).toMatchObject({ direction: 'OUTBOUND', purpose: 'appointment.reminder', lang: 'en', ref: d.id });
    expect(custom.script).not.toMatch(/Cardiology|diagnos|prescri/i);
  });

  it('never calls outside 09:00–21:00 hospital time; the call is retried later', async () => {
    provider.now = at(22);
    seen.length = 0;
    const d = await reminder();
    expect(d).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(d.lastError).toContain('Outside calling hours');
    expect(seen).toHaveLength(0);
  });

  it('a rejected call fails at once; an Exotel outage is retried', async () => {
    provider.now = at(15);
    answer = 400;
    expect(await reminder()).toMatchObject({ status: 'FAILED' });
    answer = 503;
    expect(await reminder()).toMatchObject({ status: 'PENDING' });
    answer = 200;
  });

  it('skips hospitals without a reminder flow', async () => {
    expect(await provider.call({ to: '+919876543210', hospitalId: c.hospB.id, purpose: 'appointment.reminder', script: 'x', idempotencyKey: 'k' })).toMatchObject({ status: 'NOT_CONFIGURED', reason: expect.stringContaining('EXOTEL_OUTBOUND_FLOWS') });
  });
});
