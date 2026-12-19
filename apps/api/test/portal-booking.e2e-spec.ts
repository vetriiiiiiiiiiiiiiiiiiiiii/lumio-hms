import { API, createTestApp, type TestContext } from './helpers/app';
import { createPatient, openSlots, portalPatient, setupClinic, tomorrowLocal, type Clinic } from './helpers/scheduling';

type Portal = Awaited<ReturnType<typeof portalPatient>>;

/** Online booking from the patient portal: public directory, slot holds, confirm, cancel, reschedule. */
describe('Patient portal booking (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let pt: Portal;
  let slots: string[];
  let i = 0;
  const next = () => slots[i++]!;
  const hold = (startAt: string, who: Portal = pt, doctorStaffId = c.doctor.staffId, rescheduleOf?: string) =>
    ctx.http().post(`${API}/patients/me/appointment-holds`).set(who.auth()).send({ hospitalId: c.hospA.id, doctorStaffId, startAt, rescheduleOf });
  const confirm = (holdId: string, who: Portal = pt) => ctx.http().post(`${API}/patients/me/appointments`).set(who.auth()).send({ holdId, reason: 'Check-up' });
  const slotRow = (startAt: string) => ctx.prisma.appointmentSlot.findFirstOrThrow({ where: { doctorStaffId: c.doctor.staffId, startAt: new Date(startAt) } });

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    pt = await portalPatient(ctx);
    slots = await openSlots(ctx, c);
  });
  afterAll(() => ctx.close());

  describe('public directory', () => {
    it('lists doctors of a hospital without signing in', async () => {
      const res = await ctx.http().get(`${API}/directory/hospitals/${c.hospA.id}/doctors`).expect(200);
      expect(res.body.map((d: { fullName: string }) => d.fullName)).toEqual(expect.arrayContaining(['Dr Meena Krishnan', 'Dr Arun Prakash']));
      expect(res.body[0]).not.toHaveProperty('registrationNumber');
      expect(res.body[0]).not.toHaveProperty('userId');
    });

    it('filters doctors by department', async () => {
      const res = await ctx.http().get(`${API}/directory/hospitals/${c.hospA.id}/doctors`).query({ departmentId: c.genmed.id }).expect(200);
      expect(res.body.map((d: { fullName: string }) => d.fullName)).toEqual(['Dr Arun Prakash']);
    });

    it('shows open slots without signing in, without capacity internals', async () => {
      const res = await ctx.http().get(`${API}/directory/hospitals/${c.hospA.id}/doctors/${c.doctor.staffId}/slots`).query({ date: tomorrowLocal() }).expect(200);
      expect(res.body.timeZone).toBe('Asia/Kolkata');
      expect(res.body.slots.length).toBeGreaterThan(0);
      expect(res.body.slots[0]).not.toHaveProperty('capacity');
    });

    it('hides doctors who are not accepting appointments', async () => {
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: false } });
      const res = await ctx.http().get(`${API}/directory/hospitals/${c.hospA.id}/doctors`).expect(200);
      expect(res.body.map((d: { fullName: string }) => d.fullName)).not.toContain('Dr Arun Prakash');
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: true } });
    });

    it('returns 404 for a suspended hospital', async () => {
      await ctx.prisma.hospital.update({ where: { id: c.hospB.id }, data: { status: 'SUSPENDED' } });
      await ctx.http().get(`${API}/directory/hospitals/${c.hospB.id}/doctors`).expect(404);
      const list = await ctx.http().get(`${API}/directory/hospitals`).expect(200);
      expect(list.body.map((h: { id: string }) => h.id)).not.toContain(c.hospB.id);
      await ctx.prisma.hospital.update({ where: { id: c.hospB.id }, data: { status: 'ACTIVE' } });
    });

    it('404 for an unknown hospital and 400 for a bad id', async () => {
      await ctx.http().get(`${API}/directory/hospitals/00000000-0000-4000-8000-000000000000/doctors`).expect(404);
      await ctx.http().get(`${API}/directory/hospitals/nope/doctors`).expect(400);
    });
  });

  describe('hold then confirm', () => {
    let startAt: string;
    let holdId: string;
    let appointmentId: string;

    it('holding a slot reserves it for a few minutes', async () => {
      startAt = next();
      const res = await hold(startAt).expect(201);
      holdId = res.body.holdId;
      const ms = new Date(res.body.expiresAt).getTime() - Date.now();
      expect(ms).toBeGreaterThan(4 * 60_000);
      expect(ms).toBeLessThanOrEqual(5 * 60_000 + 2000);
      expect(await slotRow(startAt)).toMatchObject({ heldCount: 1, bookedCount: 0 });
      expect(await openSlots(ctx, c)).not.toContain(startAt);
    });

    it('holding the same slot again returns the same hold', async () => {
      expect((await hold(startAt).expect(201)).body.holdId).toBe(holdId);
      expect((await slotRow(startAt)).heldCount).toBe(1);
    });

    it('another patient cannot hold or book a held slot', async () => {
      const other = await portalPatient(ctx);
      expect((await hold(startAt, other).expect(409)).body.error.code).toBe('SLOT_FULL');
      const res = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' }).expect(409);
      expect(res.body.error.code).toBe('SLOT_FULL');
    });

    it('confirming turns the hold into a WEB booking with a reference', async () => {
      const res = await confirm(holdId).expect(201);
      appointmentId = res.body.id;
      expect(res.body).toMatchObject({ status: 'CONFIRMED', source: 'WEB', startAt });
      expect(res.body.appointmentNumber).toMatch(/^LUM-A-/);
      expect(await slotRow(startAt)).toMatchObject({ heldCount: 0, bookedCount: 1 });
      expect((await ctx.prisma.appointmentSlotHold.findUniqueOrThrow({ where: { id: holdId } })).status).toBe('CONSUMED');
    });

    it('a hold can only be confirmed once', async () => {
      expect((await confirm(holdId).expect(409)).body.error.code).toBe('HOLD_EXPIRED');
    });

    it('the booking appears under upcoming appointments', async () => {
      const res = await ctx.http().get(`${API}/patients/me/appointments`).set(pt.auth()).expect(200);
      expect(res.body.upcoming.map((a: { id: string }) => a.id)).toContain(appointmentId);
      expect(res.body.upcoming[0].hospital.name).toBeTruthy();
    });

    it('reception sees the web booking too (one engine, one database)', async () => {
      const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/appointments/${appointmentId}`).set(c.reception.auth()).expect(200);
      expect(res.body.source).toBe('WEB');
      expect(res.body.patient.id).toBe(pt.patientId);
    });

    it('audit records the patient as the actor', async () => {
      const log = await ctx.prisma.auditLog.findFirstOrThrow({ where: { entityId: appointmentId, action: 'appointment.created' } });
      expect(log).toMatchObject({ actorType: 'PATIENT', actorUserId: pt.userId });
    });
  });

  describe('hold expiry and release', () => {
    it('an expired hold cannot be confirmed and its place is returned', async () => {
      const s = next();
      const me = await portalPatient(ctx);
      const h = await hold(s, me).expect(201);
      await ctx.prisma.appointmentSlotHold.update({ where: { id: h.body.holdId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await confirm(h.body.holdId, me).expect(409)).body.error.code).toBe('HOLD_EXPIRED');
      expect(await openSlots(ctx, c)).toContain(s);
      expect((await slotRow(s)).heldCount).toBe(0);
      expect((await ctx.prisma.appointmentSlotHold.findUniqueOrThrow({ where: { id: h.body.holdId } })).status).toBe('EXPIRED');
    });

    it('after expiry someone else can book the slot', async () => {
      const s = next();
      const h = await hold(s, await portalPatient(ctx)).expect(201);
      await ctx.prisma.appointmentSlotHold.update({ where: { id: h.body.holdId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(201);
    });

    it('releasing a hold frees the slot at once', async () => {
      const s = next();
      const me = await portalPatient(ctx);
      const h = await hold(s, me).expect(201);
      await ctx.http().delete(`${API}/patients/me/appointment-holds/${h.body.holdId}`).set(me.auth()).expect(204);
      expect(await openSlots(ctx, c)).toContain(s);
      await ctx.http().delete(`${API}/patients/me/appointment-holds/${h.body.holdId}`).set(me.auth()).expect(404);
    });

    it('a patient can hold at most two slots at a time', async () => {
      const other = await portalPatient(ctx);
      await hold(next(), other).expect(201);
      await hold(next(), other).expect(201);
      expect((await hold(next(), other).expect(409)).body.error.code).toBe('TOO_MANY_HOLDS');
    });

    it('two patients racing for one slot: exactly one gets the hold', async () => {
      const s = next();
      const racers = await Promise.all(Array.from({ length: 8 }, () => portalPatient(ctx)));
      const res = await Promise.all(racers.map((r) => hold(s, r)));
      expect(res.filter((r) => r.status === 201)).toHaveLength(1);
      expect((await slotRow(s)).heldCount).toBe(1);
    });

    it('cannot mark a hold as rescheduling someone else\'s appointment', async () => {
      const other = await portalPatient(ctx);
      const theirs = await ctx.prisma.appointment.findFirstOrThrow({ where: { patientId: pt.patientId } });
      await hold(next(), other, c.doctor.staffId, theirs.id).expect(404);
    });

    it('cannot confirm someone else\'s hold', async () => {
      const h = await hold(next(), await portalPatient(ctx)).expect(201);
      const other = await portalPatient(ctx);
      await confirm(h.body.holdId, other).expect(404);
    });
  });

  describe('cancel and reschedule online', () => {
    let apptId: string;
    let startAt: string;
    let rp: Portal;

    beforeAll(async () => {
      rp = await portalPatient(ctx);
      startAt = next();
      const h = await hold(startAt, rp).expect(201);
      apptId = (await confirm(h.body.holdId, rp).expect(201)).body.id;
    });

    it('moves to a new slot with a fresh hold', async () => {
      const target = next();
      expect((await hold(target, rp).expect(409)).body.error.code).toBe('DUPLICATE_BOOKING');
      const h = await hold(target, rp, c.doctor.staffId, apptId).expect(201);
      const res = await ctx.http().post(`${API}/patients/me/appointments/${apptId}/reschedule`).set(rp.auth()).send({ holdId: h.body.holdId }).expect(201);
      expect(res.body).toMatchObject({ status: 'CONFIRMED', startAt: target, rescheduledFromId: apptId });
      expect(await openSlots(ctx, c)).toContain(startAt);
      apptId = res.body.id;
    });

    it('cannot reschedule to a different doctor', async () => {
      const s2 = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[3]!;
      const h = await hold(s2, rp, c.doctor2.staffId).expect(201);
      expect((await ctx.http().post(`${API}/patients/me/appointments/${apptId}/reschedule`).set(rp.auth()).send({ holdId: h.body.holdId }).expect(400)).body.error.code).toBe('DIFFERENT_DOCTOR');
      await ctx.http().delete(`${API}/patients/me/appointment-holds/${h.body.holdId}`).set(rp.auth()).expect(204);
    });

    it('cancels own appointment', async () => {
      const res = await ctx.http().post(`${API}/patients/me/appointments/${apptId}/cancel`).set(rp.auth()).send({ reason: 'Feeling better' }).expect(201);
      expect(res.body.status).toBe('CANCELLED');
      const list = await ctx.http().get(`${API}/patients/me/appointments`).set(rp.auth()).expect(200);
      expect(list.body.past.map((a: { id: string }) => a.id)).toContain(apptId);
    });

    it('cannot cancel another patient\'s appointment', async () => {
      const other = await portalPatient(ctx);
      const h = await hold(next(), other).expect(201);
      const theirs = (await confirm(h.body.holdId, other).expect(201)).body.id;
      await ctx.http().post(`${API}/patients/me/appointments/${theirs}/cancel`).set(rp.auth()).send({ reason: 'Not mine' }).expect(404);
    });

    it('a past appointment cannot be cancelled online', async () => {
      const { insertAppointment } = await import('./helpers/scheduling');
      const past = await insertAppointment(ctx.prisma, c, rp.patientId, new Date(Date.now() - 3600_000));
      expect((await ctx.http().post(`${API}/patients/me/appointments/${past.id}/cancel`).set(rp.auth()).send({ reason: 'Too late' }).expect(409)).body.error.code).toBe('TOO_LATE_TO_CANCEL');
    });
  });

  describe('access boundaries', () => {
    it('staff tokens cannot use patient booking endpoints', async () => {
      await ctx.http().get(`${API}/patients/me/appointments`).set(c.reception.auth()).expect(403);
      await ctx.http().post(`${API}/patients/me/appointment-holds`).set(c.reception.auth()).send({ hospitalId: c.hospA.id, doctorStaffId: c.doctor.staffId, startAt: next() }).expect(403);
    });

    it('patients cannot use staff endpoints', async () => {
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/appointments`).set(pt.auth()).expect(403);
      await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).query({ q: 'any' }).set(pt.auth()).expect(403);
      await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(pt.auth()).send({ patientId: pt.patientId, doctorStaffId: c.doctor.staffId, startAt: next(), source: 'PHONE' }).expect(403);
    });

    it('booking needs a sign-in', async () => {
      await ctx.http().post(`${API}/patients/me/appointment-holds`).send({ hospitalId: c.hospA.id, doctorStaffId: c.doctor.staffId, startAt: next() }).expect(401);
      await ctx.http().get(`${API}/patients/me/appointments`).expect(401);
    });

    it.each([
      [{}],
      [{ hospitalId: 'x', doctorStaffId: 'y', startAt: 'z' }],
    ])('rejects invalid hold %j', async (body) => {
      await ctx.http().post(`${API}/patients/me/appointment-holds`).set(pt.auth()).send(body).expect(400);
    });

    it('cannot hold at a suspended hospital', async () => {
      await ctx.prisma.hospital.update({ where: { id: c.hospA.id }, data: { status: 'SUSPENDED' } });
      await hold(next(), await portalPatient(ctx)).expect(404);
      await ctx.prisma.hospital.update({ where: { id: c.hospA.id }, data: { status: 'ACTIVE' } });
    });
  });
});
