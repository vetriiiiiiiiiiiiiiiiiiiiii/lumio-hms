import { io, type Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { NotificationService, MAX_ATTEMPTS } from '../src/notifications/notification.service';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { addDays } from '../src/scheduling/time';
import { actor, openSlots, portalPatient, setupClinic, todayLocal, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 7: outbox relay, patient notifications, delivery retries, templates, live updates. */
describe('Notifications and live updates (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let worker: OutboxWorker;
  let notifications: NotificationService;
  let port: number;
  let platform: Actor;
  let adminB: Actor;
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const sockets: Socket[] = [];

  const book = async (patientId: string, source: 'PHONE' | 'WALK_IN' = 'PHONE', opts: { doctor?: 'doctor' | 'doctor2'; daysAhead?: number } = {}) => {
    const doctorStaffId = c[opts.doctor ?? 'doctor'].staffId;
    const body = source === 'WALK_IN'
      ? { patientId, doctorStaffId, departmentId: c.cardio.id, source }
      : { patientId, doctorStaffId, startAt: (await openSlots(ctx, c, addDays(todayLocal(), opts.daysAhead ?? 1), doctorStaffId))[0], source };
    const res = await ctx.http().post(`${H()}/appointments`).set(c.reception.auth()).send(body);
    if (res.status !== 201) throw new Error(`book ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; appointmentNumber: string; visit?: { id: string } };
  };
  const mine = async (p: { auth: () => Record<string, string> }) => (await ctx.http().get(`${API}/patients/me/notifications`).set(p.auth()).expect(200)).body as { unread: number; items: Array<{ id: string; eventType: string; title: string; body: string; link: string; readAt: string | null }> };
  const connect = (token: string) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(`http://127.0.0.1:${port}`, { path: '/api/v1/realtime', transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
      sockets.push(s);
      s.on('ready', () => resolve(s));
      s.on('connect_error', reject);
      s.on('disconnect', () => reject(new Error('disconnected')));
    });
  const next = <T>(s: Socket, event: string, ms = 3000) => new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${event}`)), ms);
    s.once(event, (m: T) => { clearTimeout(t); resolve(m); });
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    worker = ctx.app.get(OutboxWorker);
    notifications = ctx.app.get(NotificationService);
    await worker.drain();
    await ctx.app.listen(0, '127.0.0.1');
    port = (ctx.app.getHttpServer().address() as AddressInfo).port;
    platform = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
    adminB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
  });
  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    await ctx.close();
  });

  // ───────────────────────── Outbox relay and fan-out ─────────────────────────
  describe('outbox relay', () => {
    it('does not run on a timer in tests (workers are driven explicitly)', () => {
      expect(worker.enabled).toBe(false);
    });

    it('turns a booking into a portal notification and an email, after the transaction commits', async () => {
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      expect((await mine(p)).items).toHaveLength(0);
      ctx.email.sent.length = 0;
      const r = await worker.drain();
      expect(r.published).toBeGreaterThanOrEqual(1);
      const n = await mine(p);
      expect(n.unread).toBe(1);
      expect(n.items[0]).toMatchObject({ eventType: 'appointment.created', title: 'Appointment booked', link: '/patient/appointments', readAt: null });
      expect(n.items[0]!.body).toContain(appt.appointmentNumber);
      expect(n.items[0]!.body).toContain('Dr Meena Krishnan');
      const mail = ctx.email.sent.find((m) => m.to === p.email);
      expect(mail?.subject).toBe('Appointment booked');
      expect(mail?.text).toContain('Sign in to the patient portal');
      expect(mail?.idempotencyKey).toBeTruthy();
      expect(await ctx.prisma.transactionalOutbox.count({ where: { aggregateId: appt.id, status: 'PUBLISHED' } })).toBe(1);
    });

    it('creates each notification once even if an event is processed again', async () => {
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      await worker.drain();
      const ev = await ctx.prisma.transactionalOutbox.findFirstOrThrow({ where: { aggregateId: appt.id, eventType: 'appointment.created' } });
      expect(await notifications.fromEvent(ev)).toBe(0);
      await ctx.prisma.transactionalOutbox.update({ where: { id: ev.id }, data: { status: 'PENDING' } });
      await worker.drain();
      expect((await mine(p)).items).toHaveLength(1);
    });

    it('skips the booking message for a walk-in and sends the token on check-in instead', async () => {
      const p = await portalPatient(ctx);
      await book(p.patientId, 'WALK_IN');
      await worker.drain();
      const n = await mine(p);
      expect(n.items.map((x) => x.eventType)).toEqual(['patient.checked_in']);
      expect(n.items[0]!.body).toMatch(/token number is \d+/);
    });

    it('tells the patient when an appointment is cancelled', async () => {
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      await ctx.http().post(`${H()}/appointments/${appt.id}/cancel`).set(c.reception.auth()).send({ reason: 'Doctor on leave' }).expect(201);
      await worker.drain();
      expect((await mine(p)).items.map((x) => x.eventType)).toEqual(['appointment.cancelled', 'appointment.created']);
    });

    it('never puts clinical detail in a message', async () => {
      const rows = await ctx.prisma.notification.findMany({ select: { body: true, title: true } });
      for (const r of rows) expect(`${r.title} ${r.body}`).not.toMatch(/diagnos|result|mg\b|positive|negative/i);
    });

    it('retries a failing event with backoff and marks it FAILED after the last attempt', async () => {
      const bad = await ctx.prisma.transactionalOutbox.create({ data: { eventType: 'billing.payment.received', aggregateType: 'Invoice', aggregateId: c.hospA.id, hospitalId: c.hospA.id, payload: { paymentId: 'not-a-uuid' } } });
      await worker.relay();
      let row = await ctx.prisma.transactionalOutbox.findUniqueOrThrow({ where: { id: bad.id } });
      expect(row).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(row.availableAt.getTime()).toBeGreaterThan(Date.now());
      expect(row.lastError).toBeTruthy();
      await ctx.prisma.transactionalOutbox.update({ where: { id: bad.id }, data: { attempts: 7, availableAt: new Date() } });
      await worker.relay();
      row = await ctx.prisma.transactionalOutbox.findUniqueOrThrow({ where: { id: bad.id } });
      expect(row.status).toBe('FAILED');
    });

    it('answers 503 on the voice bridge while no bridge token is configured', async () => {
      const res = await ctx.http().post(`${API}/voice/bridge/calls`).set('Authorization', 'Bearer anything').send({}).expect(503);
      expect(res.body.error.code).toBe('VOICE_BRIDGE_NOT_CONFIGURED');
    });

    it('shows pipeline health to the platform, without payloads', async () => {
      const res = await ctx.http().get(`${API}/platform/jobs`).set(platform.auth()).expect(200);
      expect(res.body.outbox.FAILED).toBeGreaterThanOrEqual(1);
      expect(res.body.recentFailures[0]).not.toHaveProperty('payload');
      expect(res.body.workersEnabled).toBe(false);
      await ctx.http().get(`${API}/platform/jobs`).set(c.admin.auth()).expect(403);
    });
  });

  // ───────────────────────── Delivery and retries ─────────────────────────
  describe('delivery', () => {
    it('retries a failed email with backoff, then gives up and lets an admin retry', async () => {
      const p = await portalPatient(ctx);
      await book(p.patientId);
      await worker.relay();
      ctx.email.failures = 100;
      await notifications.deliverDue();
      const d = await ctx.prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'EMAIL', notification: { patientId: p.patientId } } });
      expect(d).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'HTTP 503' });
      expect(d.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
      for (let i = 1; i < MAX_ATTEMPTS; i++) {
        await ctx.prisma.notificationDelivery.update({ where: { id: d.id }, data: { nextAttemptAt: new Date() } });
        await notifications.deliverDue();
      }
      expect(await ctx.prisma.notificationDelivery.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS });
      ctx.email.failures = 0;
      const log = await ctx.http().get(`${H()}/notifications/deliveries?status=FAILED&channel=EMAIL`).set(c.admin.auth()).expect(200);
      const item = log.body.items.find((x: { id: string }) => x.id === d.id);
      expect(item.destination).toMatch(/^p\*\*\*\*@lumio\.test$/);
      expect(log.body.providers).toEqual({ EMAIL: true, SMS: false, WHATSAPP: false, VOICE: false });
      await ctx.http().post(`${H(c.hospB.id)}/notifications/deliveries/${d.id}/retry`).set(adminB.auth()).expect(404);
      await ctx.http().post(`${H()}/notifications/deliveries/${d.id}/retry`).set(c.reception.auth()).expect(403);
      await ctx.http().post(`${H()}/notifications/deliveries/${d.id}/retry`).set(c.admin.auth()).expect(201);
      await notifications.deliverDue();
      expect((await ctx.prisma.notificationDelivery.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('SENT');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'notification.delivery_retried', entityId: d.id } })).toBe(1);
      await ctx.http().post(`${H()}/notifications/deliveries/${d.id}/retry`).set(c.admin.auth()).expect(409);
    });

    it('marks SMS as skipped, not sent, while no SMS provider is connected', async () => {
      const p = await portalPatient(ctx);
      await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'SMS', enabled: true }] }).expect(200);
      await book(p.patientId);
      await worker.drain();
      const sms = await ctx.prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'SMS', notification: { patientId: p.patientId } } });
      expect(sms).toMatchObject({ status: 'SKIPPED', sentAt: null });
      expect(sms.lastError).toContain('No SMS provider');
      expect(sms.destination).toMatch(/^\+91\*+\d{4}$/);
    });

    it('sends no SMS or WhatsApp without the patient’s consent', async () => {
      const p = await portalPatient(ctx);
      await book(p.patientId);
      await worker.drain();
      expect(await ctx.prisma.notificationDelivery.count({ where: { channel: { in: ['SMS', 'WHATSAPP', 'VOICE'] }, notification: { patientId: p.patientId } } })).toBe(0);
    });

    it('keeps notifications as a record: text frozen, never deleted, only read state changes', async () => {
      const n = await ctx.prisma.notification.findFirstOrThrow();
      await expect(ctx.prisma.notification.update({ where: { id: n.id }, data: { title: 'Changed' } })).rejects.toThrow(/only readAt/);
      await expect(ctx.prisma.notification.delete({ where: { id: n.id } })).rejects.toThrow(/never deleted/);
      await ctx.prisma.notification.update({ where: { id: n.id }, data: { readAt: new Date() } });
    });
  });

  // ───────────────────────── Patient portal ─────────────────────────
  describe('patient inbox and preferences', () => {
    let p: Awaited<ReturnType<typeof portalPatient>>;
    beforeAll(async () => {
      p = await portalPatient(ctx);
      await book(p.patientId);
      await book(p.patientId, 'PHONE', { doctor: 'doctor2' });
      await worker.drain();
    });

    it('lists newest first with an unread count, and marks read', async () => {
      const n = await mine(p);
      expect(n.unread).toBe(2);
      await ctx.http().post(`${API}/patients/me/notifications/${n.items[0]!.id}/read`).set(p.auth()).expect(201);
      expect((await mine(p)).unread).toBe(1);
      expect((await ctx.http().get(`${API}/patients/me/notifications?unread=true`).set(p.auth()).expect(200)).body.items).toHaveLength(1);
      await ctx.http().post(`${API}/patients/me/notifications/read-all`).set(p.auth()).expect(201);
      expect((await mine(p)).unread).toBe(0);
    });

    it('keeps each patient to their own notifications', async () => {
      const other = await portalPatient(ctx);
      const id = (await mine(p)).items[0]!.id;
      await ctx.http().post(`${API}/patients/me/notifications/${id}/read`).set(other.auth()).expect(404);
      expect((await mine(other)).items).toEqual([]);
      await ctx.http().get(`${API}/patients/me/notifications`).set(c.reception.auth()).expect(403);
      await ctx.http().get(`${API}/patients/me/notifications`).expect(401);
    });

    it('shows channel choices with consent and connection state', async () => {
      const res = await ctx.http().get(`${API}/patients/me/notification-preferences`).set(p.auth()).expect(200);
      expect(res.body).toEqual([
        { channel: 'EMAIL', enabled: true, needsConsent: false, consented: true, providerConnected: true, contactOnFile: true },
        { channel: 'SMS', enabled: false, needsConsent: true, consented: false, providerConnected: false, contactOnFile: true },
        { channel: 'WHATSAPP', enabled: false, needsConsent: true, consented: false, providerConnected: false, contactOnFile: true },
        { channel: 'VOICE', enabled: false, needsConsent: true, consented: false, providerConnected: false, contactOnFile: true },
      ]);
    });

    it('records consent when a channel is turned on and withdraws it when turned off, audited', async () => {
      await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'WHATSAPP', enabled: true }, { channel: 'EMAIL', enabled: false }] }).expect(200);
      expect(await ctx.prisma.patientConsent.count({ where: { patientId: p.patientId, type: 'COMMUNICATION_WHATSAPP', status: 'GRANTED' } })).toBe(1);
      const off = await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'WHATSAPP', enabled: false }] }).expect(200);
      expect(off.body.find((x: { channel: string }) => x.channel === 'WHATSAPP')).toMatchObject({ enabled: false, consented: false });
      expect(await ctx.prisma.patientConsent.count({ where: { patientId: p.patientId, type: 'COMMUNICATION_WHATSAPP', status: 'WITHDRAWN' } })).toBe(1);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'notification.preferences_changed', entityId: p.patientId } })).toBe(2);
    });

    it('stops email after the patient turns it off, including mail already queued', async () => {
      await book(p.patientId, 'PHONE', { daysAhead: 2 });
      await worker.relay();
      const before = await ctx.prisma.notificationDelivery.count({ where: { channel: 'EMAIL', notification: { patientId: p.patientId } } });
      await worker.drain();
      expect(await ctx.prisma.notificationDelivery.count({ where: { channel: 'EMAIL', notification: { patientId: p.patientId } } })).toBe(before);
      const q = await ctx.prisma.notification.create({ data: { dedupeKey: 'manual-test', patientId: p.patientId, hospitalId: c.hospA.id, eventType: 'appointment.created', title: 'x', body: 'y', deliveries: { create: [{ channel: 'EMAIL' }] } } });
      await notifications.deliverDue();
      expect(await ctx.prisma.notificationDelivery.findFirstOrThrow({ where: { notificationId: q.id } })).toMatchObject({ status: 'SKIPPED', lastError: 'The patient turned this channel off' });
    });

    it.each([
      [{ preferences: [] }],
      [{ preferences: [{ channel: 'PORTAL', enabled: false }] }],
      [{ preferences: [{ channel: 'SMS', enabled: true }, { channel: 'SMS', enabled: false }] }],
    ])('rejects %j', async (body) => {
      await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send(body).expect(400);
    });
  });

  // ───────────────────────── Reminders ─────────────────────────
  describe('reminders', () => {
    it('sends one day-before reminder per appointment', async () => {
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      await worker.drain();
      const a = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } });
      const now = new Date(a.startAt.getTime() - 24 * 3600_000);
      expect((await notifications.sweepReminders(now)).appointments).toBeGreaterThanOrEqual(1);
      await notifications.sweepReminders(now);
      const n = (await mine(p)).items.filter((x) => x.eventType === 'appointment.reminder');
      expect(n).toHaveLength(1);
      expect(n[0]!.title).toBe('Appointment tomorrow');
    });
  });

  // ───────────────────────── Templates ─────────────────────────
  describe('templates', () => {
    it('lists the built-in wording', async () => {
      const res = await ctx.http().get(`${H()}/notifications/templates`).set(c.admin.auth()).expect(200);
      expect(res.body.find((t: { eventType: string }) => t.eventType === 'lab.report.released').default.body).toContain('Sign in to the patient portal');
    });

    it('lets a hospital override wording, used for new messages only', async () => {
      const saved = await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send({ eventType: 'appointment.created', channel: 'PORTAL', subject: 'Booked at {{hospitalName}}', body: 'Hi {{patientFirstName}}, see you on {{date}} at {{time}}. Ref {{reference}}.' }).expect(200);
      const p = await portalPatient(ctx);
      await book(p.patientId);
      await worker.drain();
      const n = (await mine(p)).items[0]!;
      expect(n.title).toMatch(/^Booked at /);
      expect(n.body).toMatch(/^Hi Portal, see you on/);
      await ctx.http().delete(`${H()}/notifications/templates/${saved.body.id}`).set(c.admin.auth()).expect(200);
      expect(await ctx.prisma.auditLog.count({ where: { action: { in: ['notification.template_saved', 'notification.template_removed'] }, entityId: saved.body.id } })).toBe(2);
    });

    it.each([
      ['an unknown placeholder', { eventType: 'appointment.created', channel: 'PORTAL', body: 'Your result: {{diagnosis}}' }],
      ['an unknown event', { eventType: 'lab.result.entered', channel: 'PORTAL', body: 'Hello there' }],
      ['an SMS that is too long', { eventType: 'appointment.created', channel: 'SMS', body: 'x'.repeat(400) }],
    ])('rejects %s', async (_l, body) => {
      await ctx.http().put(`${H()}/notifications/templates`).set(c.admin.auth()).send(body).expect(400);
    });

    it('keeps templates to notification managers of the hospital', async () => {
      await ctx.http().get(`${H()}/notifications/templates`).set(c.reception.auth()).expect(403);
      await ctx.http().get(`${H()}/notifications/templates`).set(adminB.auth()).expect(403);
    });
  });

  // ───────────────────────── Live events ─────────────────────────
  describe('missed-event recovery', () => {
    it('returns events after a cursor, only for topics the user may follow', async () => {
      const first = await ctx.http().get(`${H()}/live/events?topics=appointments`).set(c.reception.auth()).expect(200);
      expect(first.body).toMatchObject({ topics: ['appointments'], events: [] });
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      const res = await ctx.http().get(`${H()}/live/events?after=${encodeURIComponent(first.body.cursor)}`).set(c.reception.auth()).expect(200);
      expect(res.body.events).toEqual([expect.objectContaining({ type: 'appointment.created', topic: 'appointments', entityId: appt.id })]);
      expect(JSON.stringify(res.body)).not.toContain(p.patientId);
      expect(res.body.topics).not.toContain('voice');
      expect(res.body.topics).not.toContain('inventory');
      const again = await ctx.http().get(`${H()}/live/events?after=${encodeURIComponent(res.body.cursor)}`).set(c.reception.auth()).expect(200);
      expect(again.body.events).toEqual([]);
    });

    it('gives nothing for topics the user may not follow, and nothing across hospitals', async () => {
      const res = await ctx.http().get(`${H()}/live/events?topics=voice,inventory`).set(c.reception.auth()).expect(200);
      expect(res.body).toMatchObject({ topics: [], events: [] });
      await ctx.http().get(`${H()}/live/events`).set(c.receptionB.auth()).expect(403);
      await ctx.http().get(`${H()}/live/events?after=nonsense`).set(c.reception.auth()).expect(400);
    });
  });

  // ───────────────────────── Socket.IO ─────────────────────────
  describe('live updates over Socket.IO', () => {
    it('refuses a connection without a valid token', async () => {
      await expect(connect('not-a-token')).rejects.toThrow();
    });

    it('joins only permitted topics of hospitals the user belongs to', async () => {
      const s = await connect(c.reception.token);
      const ok = await s.emitWithAck('subscribe', { hospitalId: c.hospA.id });
      expect(ok.ok).toBe(true);
      expect(ok.topics).toContain('appointments');
      expect(ok.topics).not.toContain('inventory');
      expect(ok.topics).not.toContain('voice');
      expect(await s.emitWithAck('subscribe', { hospitalId: c.hospB.id })).toMatchObject({ ok: false, code: 'HOSPITAL_ACCESS_DENIED' });
      expect(await s.emitWithAck('subscribe', { hospitalId: 'x' })).toMatchObject({ ok: false });
    });

    it('pushes ids only, after the change is committed and relayed', async () => {
      await worker.drain();
      const s = await connect(c.reception.token);
      await s.emitWithAck('subscribe', { hospitalId: c.hospA.id, topics: ['appointments'] });
      const p = await portalPatient(ctx);
      const appt = await book(p.patientId);
      const seen: Array<Record<string, unknown>> = [];
      s.on('event', (m: Record<string, unknown>) => seen.push(m));
      await worker.relay();
      await new Promise((r) => setTimeout(r, 300));
      const ev = seen.find((m) => m.entityId === appt.id)!;
      expect(ev).toMatchObject({ type: 'appointment.created', topic: 'appointments', entity: 'Appointment', entityId: appt.id });
      expect(Object.keys(ev).sort()).toEqual(['at', 'entity', 'entityId', 'id', 'topic', 'type']);
    });

    it('sends a patient only their own notification pings', async () => {
      const p = await portalPatient(ctx);
      const other = await portalPatient(ctx);
      const mineSock = await connect(p.token);
      const otherSock = await connect(other.token);
      let leaked = false;
      otherSock.on('notification', () => (leaked = true));
      expect(await mineSock.emitWithAck('subscribe', { hospitalId: c.hospA.id })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      await book(p.patientId);
      const got = next<{ id: string }>(mineSock, 'notification');
      await worker.relay();
      expect((await got).id).toBeTruthy();
      await new Promise((r) => setTimeout(r, 200));
      expect(leaked).toBe(false);
    });

    it('drops a socket when its session is revoked', async () => {
      const u = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['RECEPTIONIST'] }] }));
      const s = await connect(u.token);
      const closed = new Promise<void>((r) => s.once('disconnect', () => r()));
      await ctx.prisma.session.updateMany({ where: { userId: u.user.id }, data: { revokedAt: new Date() } });
      await ctx.app.get(OutboxWorker)['realtime'].sweepRevoked();
      await closed;
    });
  });
});
