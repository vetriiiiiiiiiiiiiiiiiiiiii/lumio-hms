import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@lumio/db';
import { addDays, localDate } from '../../src/scheduling/time';
import { API, type TestContext } from './app';
import { bearer, createOrgWithHospitals, createUser, login, type TestUser } from './factory';

export const TZ = 'Asia/Kolkata';
export const todayLocal = () => localDate(new Date(), TZ);
export const tomorrowLocal = () => addDays(todayLocal(), 1);
const uniq = () => randomUUID().slice(0, 6).toUpperCase();

export interface Actor {
  user: TestUser;
  token: string;
  auth: () => Record<string, string>;
}

export async function actor(ctx: TestContext, user: TestUser): Promise<Actor> {
  const { accessToken } = await login(ctx, user);
  return { user, token: accessToken, auth: () => bearer(accessToken) };
}

let phoneCounter = 7000000000 + Math.floor(Math.random() * 999999);
export const nextPhone = () => `+91 9${String(++phoneCounter).slice(-9)}`;

/** A patient created directly in the DB (fast fixture for booking tests). */
export async function createPatient(prisma: PrismaClient, over: { fullName?: string; dateOfBirth?: string; phone?: string } = {}) {
  const n = await prisma.$queryRaw<{ v: bigint }[]>`SELECT nextval('patient_global_id_seq') AS v`;
  const phone = (over.phone ?? nextPhone()).replace(/\s/g, '');
  return prisma.patient.create({
    data: {
      globalPatientId: `LUM-P-${String(n[0]!.v).padStart(6, '0')}`,
      fullName: over.fullName ?? `Patient ${uniq()}`,
      dateOfBirth: new Date(`${over.dateOfBirth ?? '1990-01-01'}T00:00:00Z`),
      registrationSource: 'RECEPTION',
      contacts: { create: { type: 'PHONE', value: phone, normalizedValue: phone, isPrimary: true } },
    },
  });
}

/**
 * Org with two hospitals. Hospital A has Cardiology + General Medicine, a doctor working all day
 * every day in 15-minute slots (so tests always find future slots), a receptionist, an admin.
 */
export async function setupClinic(ctx: TestContext, opts: { capacity?: number; slotMinutes?: number } = {}) {
  const { org, hospitals } = await createOrgWithHospitals(ctx.prisma, 2);
  const [hospA, hospB] = hospitals as [(typeof hospitals)[0], (typeof hospitals)[0]];
  const cardio = await ctx.prisma.department.create({ data: { hospitalId: hospA.id, code: `CAR${uniq()}`, name: 'Cardiology', type: 'CLINICAL' } });
  const genmed = await ctx.prisma.department.create({ data: { hospitalId: hospA.id, code: `GEN${uniq()}`, name: 'General Medicine', type: 'CLINICAL' } });
  const deptB = await ctx.prisma.department.create({ data: { hospitalId: hospB.id, code: `CAR${uniq()}`, name: 'Cardiology', type: 'CLINICAL' } });

  const makeDoctor = async (hospitalId: string, departmentId: string, name: string) => {
    const user = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: ['DOCTOR'] }] });
    await ctx.prisma.user.update({ where: { id: user.id }, data: { fullName: name } });
    const staff = await ctx.prisma.staff.findUniqueOrThrow({ where: { userId_hospitalId: { userId: user.id, hospitalId } } });
    await ctx.prisma.doctorProfile.create({ data: { staffId: staff.id, specialization: 'Cardiology', consultationFee: 500 } });
    await ctx.prisma.staffDepartment.create({ data: { staffId: staff.id, departmentId, isPrimary: true } });
    for (let d = 0; d < 7; d++) {
      await ctx.prisma.doctorSchedule.create({
        data: {
          hospitalId,
          doctorStaffId: staff.id,
          departmentId,
          dayOfWeek: d,
          startMinute: 0,
          endMinute: 1440,
          slotMinutes: opts.slotMinutes ?? 15,
          capacity: opts.capacity ?? 1,
          validFrom: new Date(`${addDays(todayLocal(), -7)}T00:00:00Z`),
        },
      });
    }
    return { user, staffId: staff.id };
  };

  const doctor = await makeDoctor(hospA.id, cardio.id, 'Dr Meena Krishnan');
  const doctor2 = await makeDoctor(hospA.id, genmed.id, 'Dr Arun Prakash');
  const doctorB = await makeDoctor(hospB.id, deptB.id, 'Dr Hospital B');

  const reception = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA.id, roles: ['RECEPTIONIST'] }] }));
  const receptionB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospB.id, roles: ['RECEPTIONIST'] }] }));
  const admin = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
  const doc = await actor(ctx, doctor.user);
  const doc2 = await actor(ctx, doctor2.user);

  return { org, hospA, hospB, cardio, genmed, deptB, doctor, doctor2, doctorB, reception, receptionB, admin, doc, doc2 };
}

export type Clinic = Awaited<ReturnType<typeof setupClinic>>;

/** Future slots (ISO start times) for a doctor on a date, via the API. */
export async function openSlots(ctx: TestContext, c: Clinic, date = tomorrowLocal(), doctorStaffId = c.doctor.staffId, hospitalId = c.hospA.id): Promise<string[]> {
  const res = await ctx.http().get(`${API}/hospitals/${hospitalId}/doctors/${doctorStaffId}/slots`).query({ date }).set(hospitalId === c.hospA.id ? c.reception.auth() : c.receptionB.auth());
  if (res.status !== 200) throw new Error(`slots ${res.status} ${JSON.stringify(res.body)}`);
  return (res.body.slots as Array<{ startAt: string; status: string }>).filter((s) => s.status === 'AVAILABLE').map((s) => s.startAt);
}

/** Registers a patient through the portal and signs them in. */
export async function portalPatient(ctx: TestContext) {
  const email = `pt-${uniq().toLowerCase()}@lumio.test`;
  const password = 'patient-password-123';
  const reg = await ctx.http().post(`${API}/auth/register`).send({ fullName: `Portal ${uniq()}`, dateOfBirth: '1992-05-05', email, phone: nextPhone(), password, acceptTerms: true });
  if (reg.status !== 201) throw new Error(`register ${reg.status} ${JSON.stringify(reg.body)}`);
  const lg = await ctx.http().post(`${API}/auth/login`).send({ email, password });
  if (lg.status !== 200) throw new Error(`login ${lg.status}`);
  const user = await ctx.prisma.user.findUniqueOrThrow({ where: { email }, include: { portalAccounts: { where: { relationship: 'SELF' } } } });
  return { email, token: lg.body.accessToken as string, auth: () => bearer(lg.body.accessToken as string), patientId: user.portalAccounts[0]!.patientId, userId: user.id };
}

/** Inserts a CONFIRMED appointment at an arbitrary time (for check-in / no-show tests that depend on "now"). */
export async function insertAppointment(prisma: PrismaClient, c: Clinic, patientId: string, startAt: Date) {
  const n = await prisma.$queryRaw<{ v: bigint }[]>`SELECT nextval('appointment_number_seq') AS v`;
  return prisma.appointment.create({
    data: {
      appointmentNumber: `LUM-A-${String(n[0]!.v).padStart(6, '0')}`,
      hospitalId: c.hospA.id,
      departmentId: c.cardio.id,
      doctorStaffId: c.doctor.staffId,
      patientId,
      startAt,
      endAt: new Date(startAt.getTime() + 15 * 60000),
      source: 'PHONE',
      status: 'CONFIRMED',
    },
  });
}
