import { addDays, dayOfWeek } from '../src/scheduling/time';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, openSlots, setupClinic, tomorrowLocal, type Clinic } from './helpers/scheduling';

/** Doctor profiles, weekly schedules, leave, extra hours and slot availability. */
describe('Doctor schedules (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let newDoctorStaffId: string;
  const docs = (p = '') => `${API}/hospitals/${c.hospA.id}/doctors${p}`;

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    const u = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['DOCTOR'] }] });
    const s = await ctx.prisma.staff.findUniqueOrThrow({ where: { userId_hospitalId: { userId: u.id, hospitalId: c.hospA.id } } });
    await ctx.prisma.staffDepartment.create({ data: { staffId: s.id, departmentId: c.cardio.id } });
    newDoctorStaffId = s.id;
  });
  afterAll(() => ctx.close());

  describe('doctor profile', () => {
    it('admin creates a doctor profile', async () => {
      const res = await ctx.http().put(docs(`/${newDoctorStaffId}/profile`)).set(c.admin.auth()).send({ specialization: 'Interventional Cardiology', qualifications: 'MBBS, MD, DM', consultationFee: 800 }).expect(200);
      expect(res.body).toMatchObject({ staffId: newDoctorStaffId, specialization: 'Interventional Cardiology', consultationFee: '800', isAcceptingAppointments: true });
    });

    it('admin updates it (upsert) and the change is audited', async () => {
      await ctx.http().put(docs(`/${newDoctorStaffId}/profile`)).set(c.admin.auth()).send({ specialization: 'Cardiology', isAcceptingAppointments: true }).expect(200);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'doctor.profile_saved', metadata: { path: ['staffId'], equals: newDoctorStaffId } } })).toBe(2);
    });

    it('the doctor appears in the list with departments', async () => {
      const res = await ctx.http().get(docs()).set(c.reception.auth()).expect(200);
      const d = res.body.find((x: { staffId: string }) => x.staffId === newDoctorStaffId);
      expect(d.departments.map((x: { name: string }) => x.name)).toEqual(['Cardiology']);
    });

    it('reception cannot edit doctor profiles', async () => {
      await ctx.http().put(docs(`/${newDoctorStaffId}/profile`)).set(c.reception.auth()).send({ specialization: 'X' }).expect(403);
    });

    it('unknown staff is 404', async () => {
      await ctx.http().put(docs('/00000000-0000-4000-8000-000000000000/profile')).set(c.admin.auth()).send({ specialization: 'Cardiology' }).expect(404);
    });

    it.each([
      [{}],
      [{ specialization: 'X' }],
      [{ specialization: 'Cardiology', consultationFee: -1 }],
    ])('rejects invalid profile %j', async (body) => {
      await ctx.http().put(docs(`/${newDoctorStaffId}/profile`)).set(c.admin.auth()).send(body).expect(400);
    });
  });

  describe('weekly schedules', () => {
    const tomorrow = () => tomorrowLocal();

    it('starts with no slots', async () => {
      const res = await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date: tomorrow() }).set(c.reception.auth()).expect(200);
      expect(res.body.slots).toEqual([]);
    });

    it('admin adds a Mon–Sat 09:00–13:00 session in 20-minute slots', async () => {
      const res = await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.admin.auth())
        .send({ departmentId: c.cardio.id, daysOfWeek: [1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '13:00', slotMinutes: 20, validFrom: addDays(tomorrow(), -1) })
        .expect(201);
      expect(res.body.created).toBe(6);
    });

    it('lists the sessions with clock times', async () => {
      const res = await ctx.http().get(docs(`/${newDoctorStaffId}/schedules`)).set(c.reception.auth()).expect(200);
      expect(res.body).toHaveLength(6);
      expect(res.body[0]).toMatchObject({ startTime: '09:00', endTime: '13:00', slotMinutes: 20, capacity: 1 });
    });

    it('generates 12 slots on a working day and none on Sunday', async () => {
      for (let i = 1; i <= 7; i++) {
        const date = addDays(tomorrow(), i);
        const res = await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date }).set(c.reception.auth()).expect(200);
        expect(res.body.slots).toHaveLength(dayOfWeek(date) === 0 ? 0 : 12);
      }
    });

    it('refuses an overlapping session on the same day', async () => {
      const res = await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.admin.auth())
        .send({ departmentId: c.cardio.id, daysOfWeek: [3], startTime: '12:00', endTime: '14:00', slotMinutes: 15, validFrom: tomorrow() })
        .expect(409);
      expect(res.body.error.code).toBe('SCHEDULE_OVERLAP');
    });

    it('allows a non-overlapping evening session', async () => {
      await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.admin.auth())
        .send({ departmentId: c.cardio.id, daysOfWeek: [3], startTime: '17:00', endTime: '18:00', slotMinutes: 30, capacity: 2, validFrom: tomorrow() })
        .expect(201);
    });

    it('refuses a department the doctor does not work in', async () => {
      const res = await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.admin.auth())
        .send({ departmentId: c.genmed.id, daysOfWeek: [0], startTime: '09:00', endTime: '10:00', slotMinutes: 15, validFrom: tomorrow() })
        .expect(400);
      expect(res.body.error.code).toBe('DOCTOR_NOT_IN_DEPARTMENT');
    });

    it.each([
      [{ startTime: '10:00', endTime: '09:00' }, 'end before start'],
      [{ startTime: '09:00', endTime: '09:10', slotMinutes: 15 }, 'shorter than one slot'],
      [{ daysOfWeek: [] }, 'no days'],
      [{ daysOfWeek: [7] }, 'day 7'],
      [{ daysOfWeek: [1, 1] }, 'repeated day'],
      [{ startTime: '9am' }, 'bad clock'],
      [{ startTime: '25:00' }, 'hour 25'],
      [{ slotMinutes: 3 }, 'slot too short'],
      [{ slotMinutes: 500 }, 'slot too long'],
      [{ capacity: 0 }, 'zero capacity'],
      [{ validTo: '2000-01-01' }, 'ends before it starts'],
    ] as Array<[Record<string, unknown>, string]>)('rejects %j (%s)', async (over) => {
      await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.admin.auth())
        .send({ departmentId: c.cardio.id, daysOfWeek: [0], startTime: '06:00', endTime: '07:00', slotMinutes: 15, validFrom: tomorrow(), ...over })
        .expect(400);
    });

    it('reception cannot change schedules', async () => {
      await ctx.http().post(docs(`/${newDoctorStaffId}/schedules`)).set(c.reception.auth())
        .send({ departmentId: c.cardio.id, daysOfWeek: [0], startTime: '06:00', endTime: '07:00', slotMinutes: 15, validFrom: tomorrow() })
        .expect(403);
    });

    it('slots beyond 90 days are refused', async () => {
      const res = await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date: addDays(tomorrow(), 120) }).set(c.reception.auth()).expect(400);
      expect(res.body.error.code).toBe('OUTSIDE_BOOKING_WINDOW');
    });

    it('a bad date is refused', async () => {
      await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date: '19-12-2026' }).set(c.reception.auth()).expect(400);
    });
  });

  describe('leave and extra hours', () => {
    let date: string;
    let bookedId: string;

    beforeAll(async () => {
      date = addDays(tomorrowLocal(), 1);
      const s = (await openSlots(ctx, c, date))[40]!;
      const r = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: s, source: 'PHONE' }).expect(201);
      bookedId = r.body.id;
    });

    it('partial leave removes overlapping slots', async () => {
      const before = (await openSlots(ctx, c, date)).length;
      await ctx.http().post(docs(`/${c.doctor.staffId}/exceptions`)).set(c.admin.auth()).send({ type: 'UNAVAILABLE', date, startTime: '13:00', endTime: '14:00', reason: 'Meeting' }).expect(201);
      expect((await openSlots(ctx, c, date)).length).toBe(before - 4);
    });

    it('whole-day leave removes every slot and lists the bookings to reschedule', async () => {
      const res = await ctx.http().post(docs(`/${c.doctor.staffId}/exceptions`)).set(c.admin.auth()).send({ type: 'UNAVAILABLE', date, reason: 'Conference' }).expect(201);
      expect(res.body.affectedAppointments.map((a: { id: string }) => a.id)).toContain(bookedId);
      expect(await openSlots(ctx, c, date)).toEqual([]);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'doctor.schedule_changed', aggregateId: c.doctor.staffId } })).toBeGreaterThan(0);
    });

    it('booking on a leave day is refused', async () => {
      const t = new Date(`${date}T10:00:00+05:30`).toISOString();
      const res = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: c.doctor.staffId, startAt: t, source: 'PHONE' }).expect(400);
      expect(res.body.error.code).toBe('SLOT_NOT_AVAILABLE');
    });

    it('existing bookings are kept (reception reschedules them)', async () => {
      expect((await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: bookedId } })).status).toBe('CONFIRMED');
    });

    it('leave is listed and can be removed', async () => {
      const list = await ctx.http().get(docs(`/${c.doctor.staffId}/exceptions`)).set(c.reception.auth()).expect(200);
      const whole = list.body.find((e: { startTime: string | null; date: string }) => e.date === date && e.startTime === null);
      await ctx.http().delete(docs(`/${c.doctor.staffId}/exceptions/${whole.id}`)).set(c.admin.auth()).expect(200);
      expect((await openSlots(ctx, c, date)).length).toBeGreaterThan(0);
    });

    it('extra hours add bookable slots for the new doctor on a Sunday', async () => {
      let sunday = tomorrowLocal();
      while (dayOfWeek(sunday) !== 0) sunday = addDays(sunday, 1);
      await ctx.http().post(docs(`/${newDoctorStaffId}/exceptions`)).set(c.admin.auth()).send({ type: 'EXTRA_HOURS', date: sunday, departmentId: c.cardio.id, startTime: '10:00', endTime: '11:00', slotMinutes: 30 }).expect(201);
      const slots = await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date: sunday }).set(c.reception.auth()).expect(200);
      expect(slots.body.slots).toHaveLength(2);
      const book = await ctx.http().post(`${API}/hospitals/${c.hospA.id}/appointments`).set(c.reception.auth()).send({ patientId: (await createPatient(ctx.prisma)).id, doctorStaffId: newDoctorStaffId, startAt: slots.body.slots[0].startAt, source: 'STAFF' }).expect(201);
      expect(book.body.status).toBe('CONFIRMED');
      const ex = (await ctx.http().get(docs(`/${newDoctorStaffId}/exceptions`)).set(c.reception.auth())).body.find((e: { type: string }) => e.type === 'EXTRA_HOURS');
      const del = await ctx.http().delete(docs(`/${newDoctorStaffId}/exceptions/${ex.id}`)).set(c.admin.auth()).expect(409);
      expect(del.body.error.code).toBe('HAS_BOOKINGS');
    });

    it.each([
      [{ type: 'UNAVAILABLE', date: '2026-13-01' }],
      [{ type: 'UNAVAILABLE', date: '2027-01-01', startTime: '10:00' }],
      [{ type: 'UNAVAILABLE', date: '2027-01-01', startTime: '11:00', endTime: '10:00' }],
      [{ type: 'EXTRA_HOURS', date: '2027-01-01', startTime: '10:00', endTime: '11:00', slotMinutes: 15 }],
      [{ type: 'HOLIDAY', date: '2027-01-01' }],
    ])('rejects invalid exception %j', async (body) => {
      await ctx.http().post(docs(`/${c.doctor.staffId}/exceptions`)).set(c.admin.auth()).send(body).expect(400);
    });
  });

  describe('removing a schedule', () => {
    it('stops future slots and reports bookings that remain', async () => {
      const list = await ctx.http().get(docs(`/${newDoctorStaffId}/schedules`)).set(c.reception.auth()).expect(200);
      for (const s of list.body) {
        const res = await ctx.http().delete(docs(`/${newDoctorStaffId}/schedules/${s.id}`)).set(c.admin.auth()).expect(200);
        expect(typeof res.body.affectedAppointments).toBe('number');
      }
      let monday = tomorrowLocal();
      while (dayOfWeek(monday) !== 1) monday = addDays(monday, 1);
      const slots = await ctx.http().get(docs(`/${newDoctorStaffId}/slots`)).query({ date: monday }).set(c.reception.auth()).expect(200);
      expect(slots.body.slots).toEqual([]);
    });

    it('removing twice is 404', async () => {
      const s = await ctx.prisma.doctorSchedule.findFirstOrThrow({ where: { doctorStaffId: newDoctorStaffId, isActive: false } });
      await ctx.http().delete(docs(`/${newDoctorStaffId}/schedules/${s.id}`)).set(c.admin.auth()).expect(404);
    });
  });

  describe('isolation', () => {
    it('Hospital B staff cannot see Hospital A doctors or slots', async () => {
      await ctx.http().get(docs()).set(c.receptionB.auth()).expect(403);
      await ctx.http().get(docs(`/${c.doctor.staffId}/slots`)).query({ date: tomorrowLocal() }).set(c.receptionB.auth()).expect(403);
    });

    it('a Hospital A doctor is not found through Hospital B', async () => {
      await ctx.http().get(`${API}/hospitals/${c.hospB.id}/doctors/${c.doctor.staffId}/slots`).query({ date: tomorrowLocal() }).set(c.receptionB.auth()).expect(404);
    });

    it('a hospital admin of B cannot edit A schedules', async () => {
      const adminB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
      await ctx.http().post(docs(`/${c.doctor.staffId}/exceptions`)).set(adminB.auth()).send({ type: 'UNAVAILABLE', date: tomorrowLocal() }).expect(403);
    });
  });
});
