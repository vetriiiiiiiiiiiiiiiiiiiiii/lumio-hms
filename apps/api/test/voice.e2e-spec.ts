import { randomUUID } from 'node:crypto';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { VoiceService } from '../src/voice/voice.service';
import { addDays } from '../src/scheduling/time';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, nextPhone, openSlots, portalPatient, setupClinic, todayLocal, tomorrowLocal, type Actor, type Clinic } from './helpers/scheduling';

const TOKEN = `test-bridge-${randomUUID()}${randomUUID()}`;

/** Phase 7: the AI receptionist's backend — configuration, the bridge interface, tools, safety rules, analytics. */
describe('AI voice receptionist (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let adminB: Actor;
  let doctorOnly: Actor;
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}/voice`;
  const bridge = (path: string) => ctx.http().post(`${API}/voice/bridge${path}`).set('Authorization', `Bearer ${TOKEN}`);
  const start = async (over: Record<string, unknown> = {}) => {
    const res = await bridge('/calls').send({ hospitalId: c.hospA.id, provider: 'exotel', providerCallId: randomUUID(), callerNumber: '+91 98400 12345', ...over });
    if (res.status !== 201) throw new Error(`start ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { callId: string; callNumber: string; language: string; greeting: string; policy: string; tools: string[] };
  };
  const tool = async (callId: string, name: string, body: Record<string, unknown> = {}) => (await bridge(`/calls/${callId}/tools/${name}`).send(body).expect(201)).body as { ok: boolean; data?: Record<string, unknown>; code?: string; transfer?: boolean; say?: string };
  /** A caller already registered with phone + date of birth, identified on a new call. */
  const identified = async () => {
    const phone = nextPhone();
    const p = await createPatient(ctx.prisma, { phone, dateOfBirth: '1975-03-14' });
    const call = await start({ callerNumber: phone });
    const r = await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1975-03-14' });
    expect(r).toMatchObject({ ok: true, data: { found: true, patientId: p.id } });
    return { call, patient: p };
  };

  beforeAll(async () => {
    process.env.VOICE_BRIDGE_TOKEN = TOKEN;
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    adminB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
    doctorOnly = c.doc;
  });
  afterAll(async () => {
    delete process.env.VOICE_BRIDGE_TOKEN;
    await ctx.close();
  });

  // ───────────── Configuration ─────────────
  describe('configuration', () => {
    it('starts off, and says telephony is not connected', async () => {
      const res = await ctx.http().get(`${H()}/config`).set(c.admin.auth()).expect(200);
      expect(res.body).toMatchObject({ enabled: false, languages: ['en'], emergencyNumber: '112', recordCalls: false, keepTranscripts: false, connection: { telephonyProvider: 'none', bridgeConfigured: true, connected: false } });
    });

    it('needs a transfer number before it can be turned on', async () => {
      expect((await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ enabled: true }).expect(400)).body.error.code).toBe('TRANSFER_NUMBER_REQUIRED');
    });

    it.each([
      ['an unsupported language', { languages: ['hi'] }],
      ['no languages', { languages: [] }],
      ['a local-format number', { transferNumber: '044 1234 5678' }],
      ['closing before opening', { workingHours: [{ day: 1, open: '18:00', close: '09:00' }] }],
      ['a retention of zero days', { transcriptRetentionDays: 0 }],
      ['nothing', {}],
    ])('rejects %s', async (_l, body) => {
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send(body).expect(400);
    });

    it('turns on with English and Tamil, audited', async () => {
      const res = await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ enabled: true, phoneNumber: '+914412345678', transferNumber: '+914412340000', languages: ['en', 'ta'], workingHours: [{ day: 1, open: '08:00', close: '20:00' }] }).expect(200);
      expect(res.body).toMatchObject({ enabled: true, languages: ['en', 'ta'], transferNumber: '+914412340000' });
      expect(await ctx.prisma.auditLog.count({ where: { action: 'voice_agent.config_updated', hospitalId: c.hospA.id } })).toBe(1);
    });

    it('keeps configuration to the hospital’s administrators', async () => {
      await ctx.http().get(`${H()}/config`).set(c.reception.auth()).expect(403);
      await ctx.http().put(`${H()}/config`).set(doctorOnly.auth()).send({ enabled: false }).expect(403);
      await ctx.http().get(`${H()}/config`).set(adminB.auth()).expect(403);
    });

    it('manages FAQ answers', async () => {
      const f = await ctx.http().post(`${H()}/faqs`).set(c.admin.auth()).send({ question: 'Where can I park?', answer: 'Free parking is in the basement, entry from the east gate.' }).expect(201);
      await ctx.http().post(`${H()}/faqs`).set(c.admin.auth()).send({ language: 'ta', question: 'வருகை நேரம் என்ன?', answer: 'மாலை 4 முதல் 7 மணி வரை.' }).expect(201);
      await ctx.http().patch(`${H()}/faqs/${f.body.id}`).set(c.admin.auth()).send({ answer: 'Free parking is in the basement; use the east gate.' }).expect(200);
      await ctx.http().patch(`${H(c.hospB.id)}/faqs/${f.body.id}`).set(adminB.auth()).send({ isActive: false }).expect(404);
      await ctx.http().post(`${H()}/faqs`).set(c.admin.auth()).send({ question: 'x', answer: 'y' }).expect(400);
      expect((await ctx.http().get(`${H()}/faqs`).set(c.admin.auth()).expect(200)).body).toHaveLength(2);
    });
  });

  // ───────────── Bridge access ─────────────
  describe('bridge access', () => {
    it('refuses a wrong or missing bridge token', async () => {
      await ctx.http().post(`${API}/voice/bridge/calls`).set('Authorization', 'Bearer wrong').send({}).expect(401);
      await ctx.http().post(`${API}/voice/bridge/calls`).send({}).expect(401);
      await ctx.http().post(`${API}/voice/bridge/calls`).set(c.admin.auth()).send({}).expect(401);
    });

    it('lists the tools as JSON Schema', async () => {
      const res = await ctx.http().get(`${API}/voice/bridge/tools`).set('Authorization', `Bearer ${TOKEN}`).expect(200);
      expect(res.body.map((t: { name: string }) => t.name)).toEqual(['get_hospital_info', 'search_departments', 'search_doctors', 'get_available_slots', 'find_patient', 'register_patient', 'create_appointment', 'check_appointments', 'reschedule_appointment', 'cancel_appointment', 'get_faqs']);
      const create = res.body.find((t: { name: string }) => t.name === 'create_appointment');
      expect(create.parameters.required).toEqual(expect.arrayContaining(['patientId', 'doctorStaffId', 'startAt', 'callerConfirmed']));
    });

    it('refuses calls for a hospital where the AI receptionist is off', async () => {
      expect((await bridge('/calls').send({ hospitalId: c.hospB.id, provider: 'exotel', providerCallId: randomUUID() }).expect(409)).body.error.code).toBe('VOICE_AGENT_DISABLED');
    });
  });

  // ───────────── Calls ─────────────
  describe('a call in English', () => {
    it('introduces itself as an AI receptionist and returns the policy', async () => {
      const call = await start();
      expect(call.callNumber).toMatch(/^LUM-CALL-\d{6}$/);
      expect(call.greeting).toContain('AI virtual receptionist');
      expect(call.policy).toMatch(/not a medical professional/);
      expect(call.policy).toMatch(/only after create_appointment returns booked=true/);
      const row = await ctx.prisma.voiceCall.findUniqueOrThrow({ where: { id: call.callId } });
      expect(row.callerMasked).toBe('+91******2345');
      expect(row.callerHash).toHaveLength(64);
      expect(JSON.stringify(row)).not.toContain('9840012345');
    });

    it('is idempotent per provider call id', async () => {
      const id = randomUUID();
      const a = await start({ providerCallId: id });
      const b = await start({ providerCallId: id });
      expect(b.callId).toBe(a.callId);
    });

    it('answers hospital, department, doctor and FAQ questions from real data', async () => {
      const call = await start();
      expect((await tool(call.callId, 'get_hospital_info')).data).toMatchObject({ name: expect.any(String), emergencyNumber: '112' });
      const deps = (await tool(call.callId, 'search_departments', { query: 'cardio' })).data!.departments as Array<{ id: string; name: string }>;
      expect(deps).toEqual([{ id: c.cardio.id, name: 'Cardiology' }]);
      const docs = (await tool(call.callId, 'search_doctors', { departmentId: c.cardio.id })).data!.doctors as Array<{ name: string }>;
      expect(docs.map((d) => d.name)).toEqual(['Dr Meena Krishnan']);
      const faqs = (await tool(call.callId, 'get_faqs', { query: 'parking' })).data!.faqs as Array<{ answer: string }>;
      expect(faqs[0]!.answer).toContain('basement');
    });

    it('offers only free future slots', async () => {
      const call = await start();
      const r = await tool(call.callId, 'get_available_slots', { doctorStaffId: c.doctor.staffId, date: tomorrowLocal() });
      expect(r.data).toMatchObject({ available: true });
      expect((r.data!.slots as unknown[]).length).toBeLessThanOrEqual(12);
      const far = await tool(call.callId, 'get_available_slots', { doctorStaffId: c.doctor.staffId, date: addDays(todayLocal(), 200) });
      expect(far).toMatchObject({ ok: false, code: 'OUTSIDE_BOOKING_WINDOW' });
      const other = await tool(call.callId, 'get_available_slots', { doctorStaffId: c.doctorB.staffId, date: tomorrowLocal() });
      expect(other.ok).toBe(false);
    });

    it('says a doctor who is not taking appointments has no slots', async () => {
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: false } });
      const call = await start();
      expect((await tool(call.callId, 'get_available_slots', { doctorStaffId: c.doctor2.staffId, date: tomorrowLocal() })).data).toMatchObject({ available: false });
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: true } });
    });

    it('identifies a caller only with phone and date of birth together', async () => {
      const phone = nextPhone();
      await createPatient(ctx.prisma, { phone, dateOfBirth: '1980-01-01' });
      const call = await start();
      expect((await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1981-01-01' })).data).toEqual({ found: false });
      expect((await tool(call.callId, 'find_patient', { phone: 'abc', dateOfBirth: '1980-01-01' })).code).toBe('VALIDATION_FAILED');
      expect((await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1980-01-01' })).data).toMatchObject({ found: true, firstName: 'Patient' });
    });

    it('hands over when a phone and birth date match more than one person', async () => {
      const phone = nextPhone();
      await createPatient(ctx.prisma, { phone, dateOfBirth: '1960-06-06', fullName: 'Twin One' });
      await createPatient(ctx.prisma, { phone, dateOfBirth: '1960-06-06', fullName: 'Twin Two' });
      const call = await start();
      expect(await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1960-06-06' })).toMatchObject({ ok: false, code: 'AMBIGUOUS_PATIENT', transfer: true });
    });

    it('will not act on appointments before the caller is identified, or for someone else', async () => {
      const other = await createPatient(ctx.prisma);
      const call = await start();
      const slot = (await openSlots(ctx, c))[0];
      expect((await tool(call.callId, 'create_appointment', { patientId: other.id, doctorStaffId: c.doctor.staffId, startAt: slot, callerConfirmed: true })).code).toBe('CALLER_NOT_IDENTIFIED');
      const { call: call2 } = await identified();
      expect((await tool(call2.callId, 'create_appointment', { patientId: other.id, doctorStaffId: c.doctor.staffId, startAt: slot, callerConfirmed: true })).code).toBe('NOT_THE_CALLER');
      expect((await tool(call2.callId, 'check_appointments', { patientId: other.id })).code).toBe('NOT_THE_CALLER');
    });

    it('books nothing until the caller has confirmed the read-back', async () => {
      const { call, patient } = await identified();
      const slot = (await openSlots(ctx, c))[0];
      const r = await tool(call.callId, 'create_appointment', { patientId: patient.id, doctorStaffId: c.doctor.staffId, startAt: slot });
      expect(r).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
      expect(await ctx.prisma.appointment.count({ where: { patientId: patient.id } })).toBe(0);
    });

    it('books through the unified engine as AI_CALL and only then reports it booked', async () => {
      const { call, patient } = await identified();
      const slot = (await openSlots(ctx, c))[1]!;
      const r = await tool(call.callId, 'create_appointment', { patientId: patient.id, doctorStaffId: c.doctor.staffId, startAt: slot, reason: 'Chest check-up', callerConfirmed: true });
      expect(r).toMatchObject({ ok: true, data: { booked: true, startAt: slot } });
      const a = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: (r.data as { appointmentId: string }).appointmentId } });
      expect(a).toMatchObject({ source: 'AI_CALL', status: 'CONFIRMED', patientId: patient.id, bookedById: null });
      expect((r.data as { appointmentNumber: string }).appointmentNumber).toBe(a.appointmentNumber);
      const hist = await ctx.prisma.appointmentStatusHistory.findFirstOrThrow({ where: { appointmentId: a.id } });
      expect(hist.actorType).toBe('AI_AGENT');
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'appointment.created', aggregateId: a.id } })).toBe(1);
      const exec = await ctx.prisma.voiceAgentToolExecution.findFirstOrThrow({ where: { callId: call.callId, tool: 'create_appointment', status: 'SUCCEEDED' } });
      expect(exec.durationMs).toBeGreaterThanOrEqual(0);
      const end = await bridge(`/calls/${call.callId}/end`).send({ durationSeconds: 140, costPaise: 210 }).expect(201);
      expect(end.body).toMatchObject({ status: 'COMPLETED', outcome: 'BOOKED', durationSeconds: 140 });
    });

    it('tells exactly one of two callers racing for the last place that it is booked', async () => {
      const one = await identified();
      const two = await identified();
      const slot = (await openSlots(ctx, c))[2]!;
      const [a, b] = await Promise.all([
        tool(one.call.callId, 'create_appointment', { patientId: one.patient.id, doctorStaffId: c.doctor.staffId, startAt: slot, callerConfirmed: true }),
        tool(two.call.callId, 'create_appointment', { patientId: two.patient.id, doctorStaffId: c.doctor.staffId, startAt: slot, callerConfirmed: true }),
      ]);
      expect([a.ok, b.ok].sort()).toEqual([false, true]);
      const loser = a.ok ? b : a;
      expect(loser.data).toBeUndefined();
      expect(loser.code).toBeTruthy();
      expect(await ctx.prisma.appointment.count({ where: { startAt: new Date(slot), doctorStaffId: c.doctor.staffId, status: 'CONFIRMED' } })).toBe(1);
    });

    it('reports a backend refusal without claiming success', async () => {
      const { call, patient } = await identified();
      const past = new Date(Date.now() - 3 * 3600_000);
      past.setUTCMinutes(0, 0, 0);
      const r = await tool(call.callId, 'create_appointment', { patientId: patient.id, doctorStaffId: c.doctor.staffId, startAt: past.toISOString(), callerConfirmed: true });
      expect(r.ok).toBe(false);
      expect(r.data).toBeUndefined();
      expect(await ctx.prisma.voiceAgentToolExecution.count({ where: { callId: call.callId, tool: 'create_appointment', status: 'REJECTED' } })).toBe(1);
    });

    it('checks, moves and cancels the caller’s own appointments', async () => {
      const { call, patient } = await identified();
      const slots = await openSlots(ctx, c);
      const booked = await tool(call.callId, 'create_appointment', { patientId: patient.id, doctorStaffId: c.doctor.staffId, startAt: slots[3]!, callerConfirmed: true });
      const list = await tool(call.callId, 'check_appointments', { patientId: patient.id });
      expect((list.data!.appointments as unknown[]).length).toBe(1);
      const appointmentId = (booked.data as { appointmentId: string }).appointmentId;
      const moved = await tool(call.callId, 'reschedule_appointment', { patientId: patient.id, appointmentId, startAt: slots[4]!, callerConfirmed: true });
      expect(moved).toMatchObject({ ok: true, data: { rescheduled: true, startAt: slots[4] } });
      const newId = (moved.data as { appointmentId: string }).appointmentId;
      expect((await tool(call.callId, 'cancel_appointment', { patientId: patient.id, appointmentId: newId })).code).toBe('VALIDATION_FAILED');
      expect(await tool(call.callId, 'cancel_appointment', { patientId: patient.id, appointmentId: newId, callerConfirmed: true })).toMatchObject({ ok: true, data: { cancelled: true } });
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: newId } })).status).toBe('CANCELLED');
      expect((await bridge(`/calls/${call.callId}/end`).send({}).expect(201)).body.outcome).toBe('BOOKED');
    });

    it('cannot touch another patient’s appointment even by id', async () => {
      const victim = await createPatient(ctx.prisma);
      const vSlot = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[0]!;
      const appt = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: victim.id, doctorStaffId: c.doctor2.staffId, startAt: vSlot, source: 'PHONE' }).expect(201);
      const { call, patient } = await identified();
      const r = await tool(call.callId, 'cancel_appointment', { patientId: patient.id, appointmentId: appt.body.id, callerConfirmed: true });
      expect(r.ok).toBe(false);
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: appt.body.id } })).status).toBe('CONFIRMED');
    });

    it('registers a new caller with the minimum details, as AI_CALL', async () => {
      const phone = nextPhone();
      const call = await start({ callerNumber: phone });
      expect((await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1999-09-09' })).data).toEqual({ found: false });
      const r = await tool(call.callId, 'register_patient', { fullName: 'Lakshmi Narayanan', dateOfBirth: '1999-09-09', phone, consentConfirmed: true });
      expect(r).toMatchObject({ ok: true, data: { registered: true, globalPatientId: expect.stringMatching(/^LUM-P-\d{6}$/), firstName: 'Lakshmi' } });
      const p = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: (r.data as { patientId: string }).patientId }, include: { consents: true } });
      expect(p).toMatchObject({ registrationSource: 'AI_CALL', registeredById: null });
      expect(p.consents[0]).toMatchObject({ type: 'REGISTRATION_TERMS', source: 'AI_CALL' });
      const exec = await ctx.prisma.voiceAgentToolExecution.findFirstOrThrow({ where: { callId: call.callId, tool: 'register_patient' } });
      expect(JSON.stringify(exec.input)).not.toContain('Lakshmi');
      expect((exec.input as { fullName: string }).fullName).toBe('L. N.');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.registered', entityId: p.id, actorType: 'AI_AGENT' } })).toBe(1);
      expect((await tool(call.callId, 'register_patient', { fullName: 'Another Name', dateOfBirth: '1999-09-09', phone, consentConfirmed: true })).code).toBe('ALREADY_IDENTIFIED');
    });

    it('never creates a second record for a probable existing patient; it hands over instead', async () => {
      const phone = nextPhone();
      await createPatient(ctx.prisma, { phone, fullName: 'Ravi Shankar', dateOfBirth: '1970-02-02' });
      const call = await start({ callerNumber: phone });
      const r = await tool(call.callId, 'register_patient', { fullName: 'Ravi Shankar', dateOfBirth: '1970-02-02', phone, consentConfirmed: true });
      expect(r).toMatchObject({ ok: false, code: 'POSSIBLE_DUPLICATE', transfer: true });
      expect(await ctx.prisma.patient.count({ where: { fullName: 'Ravi Shankar' } })).toBe(1);
    });

    it('rejects unknown tools and bad input without running anything', async () => {
      const call = await start();
      await bridge(`/calls/${call.callId}/tools/drop_database`).send({}).expect(400);
      expect((await tool(call.callId, 'register_patient', { fullName: 'X', dateOfBirth: '1990-01-01', phone: nextPhone() })).code).toBe('VALIDATION_FAILED');
      await bridge(`/calls/${randomUUID()}/tools/get_faqs`).send({}).expect(404);
    });
  });

  // ───────────── Safety ─────────────
  describe('emergencies and hand-over', () => {
    it.each(['My father has severe chest pain', 'she is not breathing properly', 'he collapsed and is unconscious'])('escalates "%s" before the model sees it', async (text) => {
      const call = await start();
      const r = await bridge(`/calls/${call.callId}/screen`).send({ text }).expect(201);
      expect(r.body).toMatchObject({ emergency: true, transferTo: '+914412340000' });
      expect(r.body.say).toContain('112');
      expect(r.body.say).toMatch(/emergency/i);
      const row = await ctx.prisma.voiceCall.findUniqueOrThrow({ where: { id: call.callId } });
      expect(row).toMatchObject({ outcome: 'EMERGENCY_ESCALATED', status: 'TRANSFERRED' });
      expect((await bridge(`/calls/${call.callId}/tools/get_faqs`).send({}).expect(409)).body.error.code).toBe('CALL_NOT_ACTIVE');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'voice.emergency_escalated', entityId: call.callId } })).toBe(1);
    });

    it('lets routine requests through', async () => {
      const call = await start();
      for (const text of ['I need a cardiologist appointment tomorrow', 'What are your visiting hours?', 'Can I reschedule my appointment?']) {
        expect((await bridge(`/calls/${call.callId}/screen`).send({ text }).expect(201)).body).toEqual({ emergency: false });
      }
    });

    it('transfers when the caller asks for a person', async () => {
      const call = await start();
      const r = await bridge(`/calls/${call.callId}/transfer`).send({ reason: 'CALLER_REQUEST' }).expect(201);
      expect(r.body.transferTo).toBe('+914412340000');
      expect((await bridge(`/calls/${call.callId}/end`).send({ durationSeconds: 30 }).expect(201)).body).toMatchObject({ status: 'TRANSFERRED', outcome: 'TRANSFERRED' });
      await bridge(`/calls/${call.callId}/transfer`).send({ reason: 'CALLER_REQUEST' }).expect(409);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'voice.call.transferred', aggregateId: call.callId } })).toBe(1);
    });

    it('records a dropped call and a failed provider honestly', async () => {
      const a = await start();
      await tool(a.callId, 'get_hospital_info');
      expect((await bridge(`/calls/${a.callId}/end`).send({ status: 'ABANDONED' }).expect(201)).body).toMatchObject({ status: 'ABANDONED', outcome: 'INFORMATION' });
      const b = await start();
      expect((await bridge(`/calls/${b.callId}/end`).send({ status: 'FAILED', errorCode: 'STT_TIMEOUT' }).expect(201)).body).toMatchObject({ status: 'FAILED', outcome: 'FAILED' });
      expect((await bridge(`/calls/${b.callId}/end`).send({}).expect(201)).body.alreadyEnded).toBe(true);
    });
  });

  describe('a call in Tamil', () => {
    it('greets in Tamil and still says it is an AI', async () => {
      const call = await start({ language: 'ta' });
      expect(call.language).toBe('ta');
      expect(call.greeting).toContain('AI மெய்நிகர் வரவேற்பாளர்');
    });

    it.each(['என் அப்பாவுக்கு நெஞ்சு வலி', 'அம்மாவுக்கு மூச்சு விட முடியவில்லை', 'nenju vali romba irukku'])('escalates "%s" with a Tamil message', async (text) => {
      const call = await start({ language: 'ta' });
      const r = await bridge(`/calls/${call.callId}/screen`).send({ text }).expect(201);
      expect(r.body.emergency).toBe(true);
      expect(r.body.say).toContain('112');
      expect(r.body.say).toMatch(/அவசர/);
    });

    it('books in a Tamil call through the same tools', async () => {
      const phone = nextPhone();
      const p = await createPatient(ctx.prisma, { phone, dateOfBirth: '1965-11-30' });
      const call = await start({ language: 'ta', callerNumber: phone });
      await tool(call.callId, 'find_patient', { phone, dateOfBirth: '1965-11-30' });
      const slot = (await openSlots(ctx, c, addDays(todayLocal(), 2)))[0]!;
      expect((await tool(call.callId, 'create_appointment', { patientId: p.id, doctorStaffId: c.doctor.staffId, startAt: slot, callerConfirmed: true })).data).toMatchObject({ booked: true });
      const faqs = (await tool(call.callId, 'get_faqs', { query: 'வருகை' })).data!.faqs as Array<{ answer: string }>;
      expect(faqs[0]!.answer).toContain('மாலை');
    });

    it('falls back to the first configured language', async () => {
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ languages: ['en'] }).expect(200);
      expect((await start({ language: 'ta' })).language).toBe('en');
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ languages: ['en', 'ta'] }).expect(200);
    });
  });

  // ───────────── Consent, transcripts, recordings, retention ─────────────
  describe('privacy', () => {
    it('keeps no transcript unless the hospital keeps them and the caller agreed', async () => {
      const call = await start();
      expect((await bridge(`/calls/${call.callId}/transcript`).send({ seq: 1, speaker: 'caller', text: 'Hello' }).expect(201)).body.stored).toBe(false);
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ keepTranscripts: true, transcriptRetentionDays: 7 }).expect(200);
      expect((await bridge(`/calls/${call.callId}/transcript`).send({ seq: 1, speaker: 'caller', text: 'Hello' }).expect(201)).body.stored).toBe(false);
      await bridge(`/calls/${call.callId}/consent`).send({ type: 'TRANSCRIPT', granted: true }).expect(201);
      await bridge(`/calls/${call.callId}/consent`).send({ type: 'TRANSCRIPT', granted: false }).expect(409);
      expect((await bridge(`/calls/${call.callId}/transcript`).send({ seq: 1, speaker: 'caller', text: 'Hello' }).expect(201)).body.stored).toBe(true);
      expect((await bridge(`/calls/${call.callId}/transcript`).send({ seq: 1, speaker: 'caller', text: 'Hello' }).expect(201)).body).toMatchObject({ stored: true, duplicate: true });
      const t = await ctx.prisma.voiceCallTranscript.findFirstOrThrow({ where: { callId: call.callId } });
      await expect(ctx.prisma.voiceCallTranscript.update({ where: { id: t.id }, data: { text: 'Edited' } })).rejects.toThrow(/cannot be edited/);
    });

    it('records audio only with the setting and the caller’s consent, and deletes it after retention', async () => {
      const call = await start();
      const wav = Buffer.from('RIFF0000WAVEfmt ');
      await bridge(`/calls/${call.callId}/recording`).attach('file', wav, { filename: 'a.wav', contentType: 'audio/wav' }).expect(409);
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ recordCalls: true, recordingRetentionDays: 3 }).expect(200);
      await bridge(`/calls/${call.callId}/consent`).send({ type: 'RECORDING', granted: true }).expect(201);
      await bridge(`/calls/${call.callId}/recording`).attach('file', wav, { filename: 'a.txt', contentType: 'text/plain' }).expect(400);
      const r = await bridge(`/calls/${call.callId}/recording`).field('durationSeconds', '42').attach('file', wav, { filename: 'a.wav', contentType: 'audio/wav' }).expect(201);
      expect(new Date(r.body.deleteAfter).getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
      const swept = await ctx.app.get(VoiceService).retention(new Date(Date.now() + 10 * 86_400_000));
      expect(swept.recordings).toBeGreaterThanOrEqual(1);
      expect(swept.transcripts).toBeGreaterThanOrEqual(1);
      expect(await ctx.prisma.voiceCallRecording.count({ where: { callId: call.callId } })).toBe(0);
    });

    it('keeps call history append-only and calls undeletable', async () => {
      const ev = await ctx.prisma.voiceAgentToolExecution.findFirstOrThrow();
      await expect(ctx.prisma.voiceAgentToolExecution.update({ where: { id: ev.id }, data: { status: 'FAILED' } })).rejects.toThrow(/append-only/);
      const call = await ctx.prisma.voiceCall.findFirstOrThrow();
      await expect(ctx.prisma.voiceCall.delete({ where: { id: call.id } })).rejects.toThrow(/never deleted/);
    });
  });

  // ───────────── History, analytics, outbound ─────────────
  describe('history and analytics', () => {
    it('lists calls with masked callers and shows one call’s tool trail', async () => {
      const list = await ctx.http().get(`${H()}/calls`).set(c.admin.auth()).expect(200);
      expect(list.body.length).toBeGreaterThan(10);
      for (const row of list.body) expect(row.caller === null || /\*/.test(row.caller)).toBe(true);
      const booked = await ctx.http().get(`${H()}/calls?outcome=BOOKED`).set(c.admin.auth()).expect(200);
      const detail = await ctx.http().get(`${H()}/calls/${booked.body[0].id}`).set(c.admin.auth()).expect(200);
      expect(detail.body.tools.map((t: { tool: string }) => t.tool)).toContain('create_appointment');
      expect(JSON.stringify(detail.body.tools)).not.toMatch(/\+91\d{10}/);
      await ctx.http().get(`${H(c.hospB.id)}/calls/${booked.body[0].id}`).set(adminB.auth()).expect(404);
      await ctx.http().get(`${H()}/calls`).set(c.reception.auth()).expect(403);
    });

    it('computes analytics from the call rows', async () => {
      const res = await ctx.http().get(`${H()}/analytics`).set(c.admin.auth()).expect(200);
      const total = await ctx.prisma.voiceCall.count({ where: { hospitalId: c.hospA.id } });
      const booked = await ctx.prisma.voiceCall.count({ where: { hospitalId: c.hospA.id, outcome: 'BOOKED' } });
      expect(res.body.totalCalls).toBe(total);
      expect(res.body.outcomes.BOOKED).toBe(booked);
      expect(res.body.bookingConversionPct).toBe(Math.round((booked / total) * 1000) / 10);
      expect(res.body.emergencies).toBeGreaterThanOrEqual(6);
      expect(res.body.totalCostRupees).toBeGreaterThanOrEqual(2.1);
      expect((await ctx.http().get(`${H(c.hospB.id)}/analytics`).set(adminB.auth()).expect(200)).body.totalCalls).toBe(0);
    });

    it('queues a reminder call only with consent and the outbound setting, then skips it honestly', async () => {
      const p = await portalPatient(ctx);
      await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p.auth()).send({ preferences: [{ channel: 'VOICE', enabled: true }] }).expect(200);
      const slot = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[0]!;
      const appt = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: p.patientId, doctorStaffId: c.doctor2.staffId, startAt: slot, source: 'PHONE' }).expect(201);
      const worker = ctx.app.get(OutboxWorker);
      const notifications = ctx.app.get(OutboxWorker)['notifications'];
      const at = new Date(new Date(slot).getTime() - 24 * 3600_000);
      await notifications.sweepReminders(at);
      expect(await ctx.prisma.notificationDelivery.count({ where: { channel: 'VOICE', notification: { patientId: p.patientId } } })).toBe(0);
      await ctx.http().put(`${H()}/config`).set(c.admin.auth()).send({ outboundRemindersEnabled: true }).expect(200);
      await ctx.prisma.notification.deleteMany({ where: { patientId: p.patientId, eventType: 'appointment.reminder' } }).catch(() => undefined);
      const p2 = await portalPatient(ctx);
      await ctx.http().put(`${API}/patients/me/notification-preferences`).set(p2.auth()).send({ preferences: [{ channel: 'VOICE', enabled: true }] }).expect(200);
      const slot2 = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[0]!;
      await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: p2.patientId, doctorStaffId: c.doctor2.staffId, startAt: slot2, source: 'PHONE' }).expect(201);
      await notifications.sweepReminders(new Date(new Date(slot2).getTime() - 24 * 3600_000));
      await worker.drain();
      const d = await ctx.prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'VOICE', notification: { patientId: p2.patientId } } });
      expect(d).toMatchObject({ status: 'SKIPPED' });
      expect(d.lastError).toContain('No telephony provider');
      void appt;
    });
  });
});
