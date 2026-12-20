import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { addDays } from '../src/scheduling/time';
import { openSlots, portalPatient, setupClinic, todayLocal, type Clinic } from './helpers/scheduling';

type Req = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

describe('SMS (MSG91) and WhatsApp (Meta Cloud API) (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let worker: OutboxWorker;
  let server: Server;
  const seen: Req[] = [];
  let answer: { status: number } | null = null;
  const KEYS = ['SMS_PROVIDER', 'MSG91_AUTH_KEY', 'MSG91_API_URL', 'WHATSAPP_PROVIDER', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_API_URL'];
  const saved: Record<string, string | undefined> = {};
  const H = () => `${API}/hospitals/${c.hospA.id}`;

  beforeAll(async () => {
    // One stand-in server for both providers.
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d: Buffer) => chunks.push(d));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        seen.push({ path: req.url!, headers: req.headers, body });
        res.writeHead(answer?.status ?? 200, { 'Content-Type': 'application/json' });
        if (answer) return res.end(JSON.stringify(req.url!.startsWith('/msg91') ? { type: 'error', message: 'Template not approved' } : { error: { message: 'Template name does not exist', code: 132001 } }));
        res.end(JSON.stringify(req.url!.startsWith('/msg91') ? { type: 'success', message: `msg91-req-${seen.length}` } : { messages: [{ id: `wamid.TEST${seen.length}` }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const k of KEYS) saved[k] = process.env[k];
    Object.assign(process.env, { SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'msg91-test-key', MSG91_API_URL: `${base}/msg91`, WHATSAPP_PROVIDER: 'meta', WHATSAPP_ACCESS_TOKEN: 'meta-test-token', WHATSAPP_PHONE_NUMBER_ID: '1234567890', WHATSAPP_API_URL: `${base}/meta/v21.0` });
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    worker = ctx.app.get(OutboxWorker);
  });
  afterAll(async () => {
    await ctx.close();
    await new Promise((r) => server.close(r));
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  let day = 0;
  async function phoneBooking() {
    const p = await portalPatient(ctx);
    await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'SMS', enabled: true }, { channel: 'WHATSAPP', enabled: true }] }).expect(200);
    // A phone booking (walk-ins are at the desk, so they get no booking message).
    day += 1;
    const startAt = (await openSlots(ctx, c, addDays(todayLocal(), day), c.doctor.staffId))[0];
    await ctx.http().post(`${H()}/appointments`).set(c.reception.auth()).send({ patientId: p.patientId, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' }).expect(201);
    await worker.drain();
    const d = await ctx.prisma.notificationDelivery.findMany({ where: { notification: { patientId: p.patientId, eventType: 'appointment.created' }, channel: { in: ['SMS', 'WHATSAPP'] } } });
    return { p, sms: d.find((x) => x.channel === 'SMS')!, wa: d.find((x) => x.channel === 'WHATSAPP')! };
  }

  it('reports both providers as connected', async () => {
    const p = await portalPatient(ctx);
    const prefs = (await ctx.http().get(`${API}/patients/me/notification-preferences`).set(p.auth()).expect(200)).body as Array<{ channel: string; providerConnected: boolean }>;
    expect(prefs.filter((x) => x.channel === 'SMS' || x.channel === 'WHATSAPP').map((x) => x.providerConnected)).toEqual([true, true]);
  });

  it('sends nothing without an approved template, and says why', async () => {
    seen.length = 0;
    const { sms, wa } = await phoneBooking();
    expect(sms).toMatchObject({ status: 'SKIPPED' });
    expect(sms.lastError).toContain('No approved provider template');
    expect(wa).toMatchObject({ status: 'SKIPPED' });
    expect(seen).toHaveLength(0);
  });

  it('only safe values may fill a provider template', async () => {
    const r = await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send({ eventType: 'appointment.created', channel: 'SMS', body: 'Booked {{date}}', providerTemplateId: 'tmpl1', providerParams: ['diagnosis'] }).expect(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
    await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send({ eventType: 'appointment.created', channel: 'SMS', body: 'Booked {{date}}', providerTemplateId: 'has spaces', providerParams: [] }).expect(400);
  });

  it('sends the approved templates with only safe values', async () => {
    await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send({ eventType: 'appointment.created', channel: 'SMS', body: 'Dear {{patientFirstName}}, your appointment at {{hospitalName}} is booked. Ref {{reference}}.', providerTemplateId: '65f1c2a9d6fc0512345678ab', providerParams: ['patientFirstName', 'hospitalName', 'reference'] }).expect(200);
    await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send({ eventType: 'appointment.created', channel: 'WHATSAPP', body: 'Appointment booked at {{hospitalName}}. Ref {{reference}}.', providerTemplateId: 'appointment_booked', providerLanguage: 'ta', providerParams: ['hospitalName', 'reference'] }).expect(200);
    seen.length = 0;
    const { p, sms, wa } = await phoneBooking();
    expect(sms).toMatchObject({ status: 'SENT', providerMessageId: expect.stringMatching(/^msg91-req-/) });
    expect(wa).toMatchObject({ status: 'SENT', providerMessageId: expect.stringMatching(/^wamid\./) });
    const patient = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p.patientId }, include: { contacts: true } });
    const phone = patient.contacts.find((x) => x.type === 'PHONE')!.normalizedValue.replace(/\D/g, '');
    const appt = await ctx.prisma.appointment.findFirstOrThrow({ where: { patientId: p.patientId } });

    const m = seen.find((r) => r.path === '/msg91/api/v5/flow')!;
    expect(m.headers.authkey).toBe('msg91-test-key');
    expect(m.body).toEqual({ template_id: '65f1c2a9d6fc0512345678ab', short_url: '0', recipients: [{ mobiles: phone, var1: patient.fullName.split(' ')[0], var2: c.hospA.name, var3: appt.appointmentNumber }] });

    const w = seen.find((r) => r.path === '/meta/v21.0/1234567890/messages')!;
    expect(w.headers.authorization).toBe('Bearer meta-test-token');
    expect(w.body).toEqual({
      messaging_product: 'whatsapp', to: phone, type: 'template',
      template: { name: 'appointment_booked', language: { code: 'ta' }, components: [{ type: 'body', parameters: [{ type: 'text', text: c.hospA.name }, { type: 'text', text: appt.appointmentNumber }] }] },
    });
    // No clinical details leave the system.
    expect(JSON.stringify(seen)).not.toMatch(/Cardiology|diagnos|prescri/i);
  });

  it('retries when the provider is down, and gives up at once on a rejected template', async () => {
    answer = { status: 503 };
    const down = await phoneBooking();
    expect(down.sms).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(down.sms.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    answer = { status: 400 };
    const bad = await phoneBooking();
    expect(bad.sms).toMatchObject({ status: 'FAILED' });
    expect(bad.sms.lastError).toContain('Template not approved');
    expect(bad.wa).toMatchObject({ status: 'FAILED' });
    expect(bad.wa.lastError).toContain('Template name does not exist');
    answer = null;
  });
});
