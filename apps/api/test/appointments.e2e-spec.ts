import { API, createTestApp, type TestContext } from './helpers/app';
import { createPatient, insertAppointment, openSlots, setupClinic, todayLocal, tomorrowLocal, type Clinic } from './helpers/scheduling';

/** The unified appointment engine: staff channels, capacity, concurrency, check-in, queue. */
describe('Appointments engine (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let slots: string[];
  let slotIdx = 0;
  const nextSlot = () => slots[slotIdx++]!;
  const url = (p = '') => `${API}/hospitals/${c.hospA.id}/appointments${p}`;
  const book = (body: Record<string, unknown>, auth = c.reception.auth()) => ctx.http().post(url()).set(auth).send(body);

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    slots = await openSlots(ctx, c);
  });
  afterAll(() => ctx.close());

  describe('phone booking', () => {
    let patientId: string;
    let startAt: string;
    let appointmentId: string;

    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      startAt = nextSlot();
    });

    it('books a confirmed appointment with a readable reference', async () => {
      const res = await book({ patientId, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE', reason: 'Chest pain follow-up' }).expect(201);
      appointmentId = res.body.id;
      expect(res.body.appointmentNumber).toMatch(/^LUM-A-\d{6,}$/);
      expect(res.body).toMatchObject({ status: 'CONFIRMED', source: 'PHONE', startAt });
      expect(res.body.department.id).toBe(c.cardio.id);
      expect(res.body.doctor.fullName).toBe('Dr Meena Krishnan');
    });

    it('records status history, audit and an outbox event in the same transaction', async () => {
      const history = await ctx.prisma.appointmentStatusHistory.findMany({ where: { appointmentId } });
      expect(history.map((h) => h.toStatus)).toEqual(['CONFIRMED']);
      expect(await ctx.prisma.auditLog.count({ where: { entityId: appointmentId, action: 'appointment.created' } })).toBe(1);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { aggregateId: appointmentId, eventType: 'appointment.created' } })).toBe(1);
    });

    it('the slot now shows as full', async () => {
      expect(await openSlots(ctx, c)).not.toContain(startAt);
      const slot = await ctx.prisma.appointmentSlot.findFirstOrThrow({ where: { doctorStaffId: c.doctor.staffId, startAt: new Date(startAt) } });
      expect(slot).toMatchObject({ bookedCount: 1, heldCount: 0, capacity: 1 });
    });

    it('another patient cannot take the same slot', async () => {
      const other = await createPatient(ctx.prisma);
      const res = await book({ patientId: other.id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' }).expect(409);
      expect(res.body.error.code).toBe('SLOT_FULL');
    });

    it('the same patient cannot book the same doctor twice on one day', async () => {
      const res = await book({ patientId, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'STAFF' }).expect(409);
      expect(res.body.error.code).toBe('DUPLICATE_BOOKING');
    });

    it('the same patient can book a different doctor that day', async () => {
      const s2 = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[5]!;
      await book({ patientId, doctorStaffId: c.doctor2.staffId, startAt: s2, source: 'STAFF' }).expect(201);
    });

    it('can be read back with its history', async () => {
      const res = await ctx.http().get(url(`/${appointmentId}`)).set(c.reception.auth()).expect(200);
      expect(res.body.history).toHaveLength(1);
      expect(res.body.patient.id).toBe(patientId);
    });
  });

  describe('validation of the requested time', () => {
    let patientId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
    });

    it('rejects a time that is not a slot boundary', async () => {
      const t = new Date(new Date(slots[40]!).getTime() + 7 * 60000).toISOString();
      expect((await book({ patientId, doctorStaffId: c.doctor.staffId, startAt: t, source: 'PHONE' }).expect(400)).body.error.code).toBe('SLOT_NOT_AVAILABLE');
    });

    it('rejects a time in the past', async () => {
      const t = new Date(Date.now() - 3600_000);
      t.setUTCMinutes(0, 0, 0);
      expect((await book({ patientId, doctorStaffId: c.doctor.staffId, startAt: t.toISOString(), source: 'PHONE' }).expect(400)).body.error.code).toBe('SLOT_IN_PAST');
    });

    it('rejects a time beyond the booking window', async () => {
      const t = new Date(Date.now() + 120 * 86400_000);
      t.setUTCMinutes(0, 0, 0);
      expect((await book({ patientId, doctorStaffId: c.doctor.staffId, startAt: t.toISOString(), source: 'PHONE' }).expect(400)).body.error.code).toBe('OUTSIDE_BOOKING_WINDOW');
    });

    it('rejects an unknown doctor', async () => {
      await book({ patientId, doctorStaffId: '00000000-0000-4000-8000-000000000000', startAt: slots[41], source: 'PHONE' }).expect(404);
    });

    it('rejects a doctor from another hospital', async () => {
      await book({ patientId, doctorStaffId: c.doctorB.staffId, startAt: slots[41], source: 'PHONE' }).expect(404);
    });

    it('rejects an unknown patient', async () => {
      await book({ patientId: '00000000-0000-4000-8000-000000000000', doctorStaffId: c.doctor.staffId, startAt: slots[41], source: 'PHONE' }).expect(404);
    });

    it.each([
      [{}, 'empty body'],
      [{ doctorStaffId: 'x', source: 'PHONE' }, 'bad ids'],
      [{ source: 'WEB' }, 'WEB is portal-only'],
      [{ source: 'AI_CALL' }, 'AI_CALL is voice-agent-only'],
      [{ source: 'PHONE' }, 'PHONE without a slot'],
      [{ source: 'WALK_IN' }, 'walk-in without department'],
      [{ source: 'PHONE', startAt: 'tomorrow' }, 'non-ISO time'],
    ] as Array<[Record<string, unknown>, string]>)('400 for %j (%s)', async (body) => {
      const res = await book({ patientId, doctorStaffId: c.doctor.staffId, ...body }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rejects booking for a merged patient record', async () => {
      const survivor = await createPatient(ctx.prisma);
      const merged = await createPatient(ctx.prisma);
      await ctx.prisma.patient.update({ where: { id: merged.id }, data: { status: 'MERGED', mergedIntoId: survivor.id } });
      expect((await book({ patientId: merged.id, doctorStaffId: c.doctor.staffId, startAt: slots[42], source: 'PHONE' }).expect(409)).body.error.code).toBe('PATIENT_MERGED');
    });

    it('rejects booking when the doctor is not accepting appointments', async () => {
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: false } });
      const s = (await ctx.http().get(`${API}/hospitals/${c.hospA.id}/doctors/${c.doctor2.staffId}/slots`).query({ date: tomorrowLocal() }).set(c.reception.auth())).body;
      expect(s.acceptingAppointments).toBe(false);
      expect(s.slots.every((x: { available: number }) => x.available === 0)).toBe(true);
      expect((await book({ patientId, doctorStaffId: c.doctor2.staffId, startAt: slots[43], source: 'PHONE' }).expect(409)).body.error.code).toBe('DOCTOR_NOT_ACCEPTING');
      await ctx.prisma.doctorProfile.update({ where: { staffId: c.doctor2.staffId }, data: { isAcceptingAppointments: true } });
    });
  });

  describe('double-booking protection under concurrency', () => {
    it('20 parallel bookings for one slot: exactly one succeeds', async () => {
      const startAt = nextSlot();
      const patients = await Promise.all(Array.from({ length: 20 }, () => createPatient(ctx.prisma)));
      const results = await Promise.all(patients.map((p) => book({ patientId: p.id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' })));
      const codes = results.map((r) => r.status).sort();
      expect(codes.filter((s) => s === 201)).toHaveLength(1);
      expect(codes.filter((s) => s === 409)).toHaveLength(19);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'SLOT_FULL')).toBe(true);
      const slot = await ctx.prisma.appointmentSlot.findFirstOrThrow({ where: { doctorStaffId: c.doctor.staffId, startAt: new Date(startAt) } });
      expect(slot.bookedCount).toBe(1);
      expect(await ctx.prisma.appointment.count({ where: { slotId: slot.id, status: 'CONFIRMED' } })).toBe(1);
    });

    it('the same patient booking the same slot 10 times in parallel gets one appointment', async () => {
      const startAt = nextSlot();
      const p = await createPatient(ctx.prisma);
      const results = await Promise.all(Array.from({ length: 10 }, () => book({ patientId: p.id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(await ctx.prisma.appointment.count({ where: { patientId: p.id, status: 'CONFIRMED' } })).toBe(1);
    });

    it('the database itself refuses to oversell a slot (CHECK constraint)', async () => {
      const slot = await ctx.prisma.appointmentSlot.findFirstOrThrow({ where: { doctorStaffId: c.doctor.staffId, bookedCount: 1, capacity: 1 } });
      await expect(ctx.prisma.$executeRaw`UPDATE appointment_slots SET "bookedCount" = 2 WHERE id = ${slot.id}::uuid`).rejects.toThrow(/appointment_slots_counts_chk/);
      await expect(ctx.prisma.$executeRaw`UPDATE appointment_slots SET "bookedCount" = -1 WHERE id = ${slot.id}::uuid`).rejects.toThrow(/appointment_slots_counts_chk/);
    });

    it('status history cannot be rewritten', async () => {
      const h = await ctx.prisma.appointmentStatusHistory.findFirstOrThrow();
      await expect(ctx.prisma.appointmentStatusHistory.update({ where: { id: h.id }, data: { reason: 'edited' } })).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.appointmentStatusHistory.delete({ where: { id: h.id } })).rejects.toThrow(/append-only/);
    });
  });

  describe('batch slots (capacity > 1)', () => {
    let batch: Clinic;
    beforeAll(async () => {
      batch = await setupClinic(ctx, { capacity: 3, slotMinutes: 60 });
    });

    it('10 parallel bookings into a 3-place slot: exactly three succeed', async () => {
      const startAt = (await openSlots(ctx, batch))[3]!;
      const patients = await Promise.all(Array.from({ length: 10 }, () => createPatient(ctx.prisma)));
      const results = await Promise.all(
        patients.map((p) => ctx.http().post(`${API}/hospitals/${batch.hospA.id}/appointments`).set(batch.reception.auth()).send({ patientId: p.id, doctorStaffId: batch.doctor.staffId, startAt, source: 'PHONE' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(3);
      const res = await ctx.http().get(`${API}/hospitals/${batch.hospA.id}/doctors/${batch.doctor.staffId}/slots`).query({ date: tomorrowLocal() }).set(batch.reception.auth());
      const s = res.body.slots.find((x: { startAt: string }) => x.startAt === startAt);
      expect(s).toMatchObject({ capacity: 3, available: 0, status: 'FULL' });
    });

    it('availability counts down as places are taken', async () => {
      const startAt = (await openSlots(ctx, batch))[5]!;
      const get = async () => (await ctx.http().get(`${API}/hospitals/${batch.hospA.id}/doctors/${batch.doctor.staffId}/slots`).query({ date: tomorrowLocal() }).set(batch.reception.auth())).body.slots.find((x: { startAt: string }) => x.startAt === startAt).available;
      expect(await get()).toBe(3);
      await ctx.http().post(`${API}/hospitals/${batch.hospA.id}/appointments`).set(batch.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: batch.doctor.staffId, startAt, source: 'PHONE' }).expect(201);
      expect(await get()).toBe(2);
    });
  });

  describe('cancel and reschedule', () => {
    it('cancelling frees the slot for someone else', async () => {
      const startAt = nextSlot();
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' }).expect(201);
      const res = await ctx.http().post(url(`/${a.body.id}/cancel`)).set(c.reception.auth()).send({ reason: 'Patient called to cancel' }).expect(201);
      expect(res.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Patient called to cancel' });
      await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt, source: 'PHONE' }).expect(201);
    });

    it('cancelling twice is refused', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }).expect(201);
      await ctx.http().post(url(`/${a.body.id}/cancel`)).set(c.reception.auth()).send({ reason: 'First' }).expect(201);
      expect((await ctx.http().post(url(`/${a.body.id}/cancel`)).set(c.reception.auth()).send({ reason: 'Again' }).expect(409)).body.error.code).toBe('INVALID_STATUS_TRANSITION');
    });

    it('a cancel reason is required', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }).expect(201);
      await ctx.http().post(url(`/${a.body.id}/cancel`)).set(c.reception.auth()).send({}).expect(400);
    });

    it('rescheduling moves the booking and frees the old slot', async () => {
      const [from, to] = [nextSlot(), nextSlot()];
      const p = await createPatient(ctx.prisma);
      const a = await book({ patientId: p.id, doctorStaffId: c.doctor.staffId, startAt: from, source: 'PHONE' }).expect(201);
      const res = await ctx.http().post(url(`/${a.body.id}/reschedule`)).set(c.reception.auth()).send({ startAt: to, reason: 'Patient asked for later' }).expect(201);
      expect(res.body).toMatchObject({ status: 'CONFIRMED', startAt: to, rescheduledFromId: a.body.id });
      expect(res.body.appointmentNumber).not.toBe(a.body.appointmentNumber);
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: a.body.id } })).status).toBe('RESCHEDULED');
      expect(await openSlots(ctx, c)).toContain(from);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { aggregateId: res.body.id, eventType: 'appointment.rescheduled' } })).toBe(1);
    });

    it('rescheduling into a full slot fails and leaves the original booking untouched', async () => {
      const [mine, taken] = [nextSlot(), nextSlot()];
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: mine, source: 'PHONE' }).expect(201);
      await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: taken, source: 'PHONE' }).expect(201);
      expect((await ctx.http().post(url(`/${a.body.id}/reschedule`)).set(c.reception.auth()).send({ startAt: taken }).expect(409)).body.error.code).toBe('SLOT_FULL');
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: a.body.id } })).status).toBe('CONFIRMED');
      expect(await openSlots(ctx, c)).not.toContain(mine);
    });

    it('rescheduling to the same time is refused', async () => {
      const s = nextSlot();
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(201);
      expect((await ctx.http().post(url(`/${a.body.id}/reschedule`)).set(c.reception.auth()).send({ startAt: s }).expect(400)).body.error.code).toBe('SAME_SLOT');
    });

    it('a cancelled appointment cannot be rescheduled', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }).expect(201);
      await ctx.http().post(url(`/${a.body.id}/cancel`)).set(c.reception.auth()).send({ reason: 'No longer needed' }).expect(201);
      await ctx.http().post(url(`/${a.body.id}/reschedule`)).set(c.reception.auth()).send({ startAt: nextSlot() }).expect(409);
    });
  });

  describe('walk-in, check-in and the queue', () => {
    it('a walk-in joins today\'s queue immediately with a visit and token', async () => {
      const p = await createPatient(ctx.prisma);
      const res = await book({ patientId: p.id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' }).expect(201);
      expect(res.body).toMatchObject({ status: 'CHECKED_IN', source: 'WALK_IN' });
      expect(res.body.visit.visitNumber).toMatch(/^LUM-V-\d{6,}$/);
      expect(res.body.visit.tokenNumber).toBeGreaterThanOrEqual(1);
    });

    it('walk-in tokens count up per doctor', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' }).expect(201);
      const b = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' }).expect(201);
      expect(b.body.visit.tokenNumber).toBe(a.body.visit.tokenNumber + 1);
    });

    it('10 concurrent walk-ins get 10 distinct consecutive tokens', async () => {
      const patients = await Promise.all(Array.from({ length: 10 }, () => createPatient(ctx.prisma)));
      const res = await Promise.all(patients.map((p) => book({ patientId: p.id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' })));
      expect(res.every((r) => r.status === 201)).toBe(true);
      const tokens = res.map((r) => r.body.visit.tokenNumber as number).sort((x, y) => x - y);
      expect(new Set(tokens).size).toBe(10);
      expect(tokens[9]! - tokens[0]!).toBe(9);
    });

    it('a walk-in needs a department the doctor works in', async () => {
      const p = await createPatient(ctx.prisma);
      expect((await book({ patientId: p.id, doctorStaffId: c.doctor2.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(400)).body.error.code).toBe('DOCTOR_NOT_IN_DEPARTMENT');
    });

    it('cannot check in before the appointment day', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }).expect(201);
      expect((await ctx.http().post(url(`/${a.body.id}/check-in`)).set(c.reception.auth()).expect(409)).body.error.code).toBe('NOT_APPOINTMENT_DAY');
    });

    it('checks in a same-day appointment, creating the visit', async () => {
      const p = await createPatient(ctx.prisma);
      const a = await insertAppointment(ctx.prisma, c, p.id, new Date(Date.now() + 60_000));
      const res = await ctx.http().post(url(`/${a.id}/check-in`)).set(c.reception.auth()).expect(201);
      expect(res.body.status).toBe('CHECKED_IN');
      expect(res.body.checkedInAt).toBeTruthy();
      const visit = await ctx.prisma.visit.findUniqueOrThrow({ where: { appointmentId: a.id } });
      expect(visit).toMatchObject({ patientId: p.id, status: 'OPEN', hospitalId: c.hospA.id });
      expect(await ctx.prisma.transactionalOutbox.count({ where: { aggregateId: visit.id, eventType: 'visit.created' } })).toBe(1);
      expect((await ctx.http().post(url(`/${a.id}/check-in`)).set(c.reception.auth()).expect(409)).body.error.code).toBe('INVALID_STATUS_TRANSITION');
    });

    it('the queue lists today\'s visits in token order with positions', async () => {
      const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/queue`).query({ doctorStaffId: c.doctor2.staffId }).set(c.doc2.auth()).expect(200);
      expect(res.body.date).toBe(todayLocal());
      const tokens = res.body.items.map((i: { tokenNumber: number }) => i.tokenNumber);
      expect(tokens).toEqual([...tokens].sort((x: number, y: number) => x - y));
      const positions = res.body.items.map((i: { queuePosition: number | null }) => i.queuePosition).filter((x: number | null) => x !== null);
      expect(positions).toEqual(positions.map((_: number, i: number) => i + 1));
    });

    it('treating doctor runs the consultation: in consultation → completed', async () => {
      const p = await createPatient(ctx.prisma);
      const a = await book({ patientId: p.id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' }).expect(201);
      expect((await ctx.http().post(url(`/${a.body.id}/status`)).set(c.doc2.auth()).send({ status: 'COMPLETED' }).expect(409)).body.error.code).toBe('INVALID_STATUS_TRANSITION');
      await ctx.http().post(url(`/${a.body.id}/status`)).set(c.doc2.auth()).send({ status: 'IN_CONSULTATION' }).expect(201);
      const done = await ctx.http().post(url(`/${a.body.id}/status`)).set(c.doc2.auth()).send({ status: 'COMPLETED' }).expect(201);
      expect(done.body.status).toBe('COMPLETED');
      expect(done.body.visit.status).toBe('COMPLETED');
      const history = await ctx.prisma.appointmentStatusHistory.findMany({ where: { appointmentId: a.body.id }, orderBy: { changedAt: 'asc' } });
      expect(history.map((h) => h.toStatus)).toEqual(['CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED']);
    });

    it('another doctor cannot change a consultation that is not theirs', async () => {
      const a = await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor2.staffId, departmentId: c.genmed.id, source: 'WALK_IN' }).expect(201);
      await ctx.http().post(url(`/${a.body.id}/status`)).set(c.doc.auth()).send({ status: 'IN_CONSULTATION' }).expect(403);
    });

    it('a doctor cannot mark a no-show (reception only)', async () => {
      const a = await insertAppointment(ctx.prisma, c, (await createPatient(ctx.prisma)).id, new Date(Date.now() - 30 * 60_000));
      await ctx.http().post(url(`/${a.id}/status`)).set(c.doc.auth()).send({ status: 'NO_SHOW' }).expect(403);
    });

    it('no-show only after the appointment time', async () => {
      const future = await insertAppointment(ctx.prisma, c, (await createPatient(ctx.prisma)).id, new Date(Date.now() + 3600_000));
      expect((await ctx.http().post(url(`/${future.id}/status`)).set(c.reception.auth()).send({ status: 'NO_SHOW' }).expect(409)).body.error.code).toBe('TOO_EARLY_FOR_NO_SHOW');
      const past = await insertAppointment(ctx.prisma, c, (await createPatient(ctx.prisma)).id, new Date(Date.now() - 3600_000));
      expect((await ctx.http().post(url(`/${past.id}/status`)).set(c.reception.auth()).send({ status: 'NO_SHOW' }).expect(201)).body.status).toBe('NO_SHOW');
    });

    it('receptionist cannot book with check-in if they lack the permission (lab tech)', async () => {
      // Lab staff have no appointment.create at all.
      const { createUser } = await import('./helpers/factory');
      const { actor } = await import('./helpers/scheduling');
      const lab = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['LAB_TECHNICIAN'] }] }));
      await book({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }, lab.auth()).expect(403);
    });
  });

  describe('reception dashboard lists and stats', () => {
    it.each(['today', 'upcoming', 'all', 'checked_in', 'waiting', 'completed', 'cancelled'])('tab %s returns a page from the database', async (tab) => {
      const res = await ctx.http().get(url()).query({ tab }).set(c.reception.auth()).expect(200);
      expect(res.body).toMatchObject({ page: 1, pageSize: 25 });
      expect(typeof res.body.total).toBe('number');
      expect(res.body.items.length).toBeLessThanOrEqual(25);
    });

    it('upcoming tab contains tomorrow\'s confirmed bookings only', async () => {
      const res = await ctx.http().get(url()).query({ tab: 'upcoming', pageSize: 100 }).set(c.reception.auth()).expect(200);
      expect(res.body.total).toBeGreaterThan(0);
      expect(res.body.items.every((a: { status: string }) => ['CONFIRMED', 'PENDING'].includes(a.status))).toBe(true);
    });

    it('filters by doctor and source', async () => {
      const res = await ctx.http().get(url()).query({ tab: 'today', doctorStaffId: c.doctor2.staffId, source: 'WALK_IN', pageSize: 100 }).set(c.reception.auth()).expect(200);
      expect(res.body.total).toBeGreaterThan(0);
      expect(res.body.items.every((a: { source: string; doctor: { staffId: string } }) => a.source === 'WALK_IN' && a.doctor.staffId === c.doctor2.staffId)).toBe(true);
    });

    it('waiting tab lists only checked-in patients', async () => {
      const res = await ctx.http().get(url()).query({ tab: 'waiting', pageSize: 100 }).set(c.reception.auth()).expect(200);
      expect(res.body.items.every((a: { status: string }) => a.status === 'CHECKED_IN')).toBe(true);
    });

    it('stats match the list for the same day', async () => {
      const date = tomorrowLocal();
      const stats = await ctx.http().get(url('/stats')).query({ date }).set(c.reception.auth()).expect(200);
      const confirmed = await ctx.prisma.appointment.count({ where: { hospitalId: c.hospA.id, status: 'CONFIRMED', startAt: { gte: new Date(`${date}T00:00:00+05:30`), lt: new Date(new Date(`${date}T00:00:00+05:30`).getTime() + 86400_000) } } });
      expect(stats.body.byStatus.CONFIRMED).toBe(confirmed);
      expect(stats.body.bySource.PHONE).toBeGreaterThan(0);
    });

    it('rejects an invalid tab', async () => {
      await ctx.http().get(url()).query({ tab: 'everything' }).set(c.reception.auth()).expect(400);
    });
  });

  describe('hospital isolation', () => {
    it('Hospital B reception cannot list, read or book in Hospital A', async () => {
      const any = await ctx.prisma.appointment.findFirstOrThrow({ where: { hospitalId: c.hospA.id } });
      await ctx.http().get(url()).set(c.receptionB.auth()).expect(403);
      await ctx.http().get(url(`/${any.id}`)).set(c.receptionB.auth()).expect(403);
      await book({ patientId: any.patientId, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }, c.receptionB.auth()).expect(403);
    });

    it('a Hospital A appointment is not visible through Hospital B\'s URL', async () => {
      const any = await ctx.prisma.appointment.findFirstOrThrow({ where: { hospitalId: c.hospA.id } });
      await ctx.http().get(`${API}/hospitals/${c.hospB.id}/appointments/${any.id}`).set(c.receptionB.auth()).expect(404);
      await ctx.http().post(`${API}/hospitals/${c.hospB.id}/appointments/${any.id}/cancel`).set(c.receptionB.auth()).send({ reason: 'Not mine' }).expect(404);
    });

    it('the same global patient can book at both hospitals', async () => {
      const p = await createPatient(ctx.prisma);
      await book({ patientId: p.id, doctorStaffId: c.doctor.staffId, startAt: nextSlot(), source: 'PHONE' }).expect(201);
      const bSlot = (await openSlots(ctx, c, tomorrowLocal(), c.doctorB.staffId, c.hospB.id))[10]!;
      await ctx.http().post(`${API}/hospitals/${c.hospB.id}/appointments`).set(c.receptionB.auth()).send({ patientId: p.id, doctorStaffId: c.doctorB.staffId, startAt: bSlot, source: 'PHONE' }).expect(201);
      expect(await ctx.prisma.appointment.count({ where: { patientId: p.id } })).toBe(2);
    });
  });
});
