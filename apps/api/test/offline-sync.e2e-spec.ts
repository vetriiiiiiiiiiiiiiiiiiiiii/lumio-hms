import { randomUUID } from 'node:crypto';
import { localDate, zonedToUtc } from '../src/scheduling/time';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, setupClinic, TZ, type Actor, type Clinic } from './helpers/scheduling';

/** Limited offline saving: vitals, nursing notes and doses carry an app-made id and are stored once. */
describe('Offline nursing entries sync safely (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let nurse: Actor;
  let nurse2: Actor;
  let adm: { id: string };
  let other: { id: string };
  let orderId: string;
  let dose: string;
  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const post = (p: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${p}`).set(a.auth()).send(body as object);
  const role = async (roles: string[]) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles }] }));
  const soon = () => {
    const at = new Date(Date.now() + 60 * 60_000);
    const day = localDate(at, TZ);
    const [hh, mm] = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at).split(':');
    return { time: `${hh}:${mm}`, iso: zonedToUtc(day, Number(hh) * 60 + Number(mm), TZ).toISOString() };
  };
  async function admit(bedId: string) {
    const pid = (await createPatient(ctx.prisma)).id;
    const a = (await post('/admissions', c.doc, { patientId: pid, reason: 'Fever and breathlessness for three days' }).expect(201)).body;
    await post(`/admissions/${a.id}/admit`, c.reception, { bedId }).expect(201);
    await post(`/admissions/${a.id}/nurses`, nurse, {}).expect(201);
    return a as { id: string };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    nurse = await role(['NURSE']);
    nurse2 = await role(['NURSE']);
    const ward = (await post('/wards', c.admin, { code: 'OW1', name: 'Offline Ward', type: 'GENERAL', dailyRate: 1000 }).expect(201)).body.id;
    const beds = (await post(`/wards/${ward}/beds`, c.admin, { codes: ['O1', 'O2'] }).expect(201)).body as Array<{ id: string }>;
    adm = await admit(beds[0]!.id);
    other = await admit(beds[1]!.id);
    await post(`/admissions/${adm.id}/nurses`, nurse2, {}).expect(201);
    // Admitted two hours ago, so entries taken earlier while offline fall inside the stay.
    await ctx.prisma.admission.update({ where: { id: adm.id }, data: { admittedAt: new Date(Date.now() - 2 * 3_600_000) } });
    const s = soon();
    dose = s.iso;
    orderId = (await post(`/admissions/${adm.id}/medication-orders`, c.doc, { medicineName: 'Ceftriaxone', strength: '1 g', dose: '1 g', route: 'IV', frequency: 'Once daily', scheduleTimes: [s.time] }).expect(201)).body.id;
  });
  afterAll(() => ctx.close());

  it('stores vitals once when the app sends them again, keeping the time they were taken', async () => {
    const clientId = randomUUID();
    const takenAt = new Date(Date.now() - 20 * 60_000).toISOString();
    const first = (await post(`/admissions/${adm.id}/observations`, nurse, { clientId, recordedAt: takenAt, pulse: 92 }).expect(201)).body;
    expect(first).toMatchObject({ replayed: false, recordedAt: takenAt });
    const again = (await post(`/admissions/${adm.id}/observations`, nurse, { clientId, recordedAt: takenAt, pulse: 92 }).expect(201)).body;
    expect(again).toEqual({ id: first.id, recordedAt: takenAt, replayed: true });
    expect(await ctx.prisma.nursingObservation.count({ where: { clientId } })).toBe(1);
  });

  it('two copies arriving at the same moment still make one record', async () => {
    const clientId = randomUUID();
    const rs = await Promise.all([1, 2, 3].map(() => post(`/admissions/${adm.id}/observations`, nurse, { clientId, spo2: 96 })));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
    expect(await ctx.prisma.nursingObservation.count({ where: { clientId } })).toBe(1);
  });

  it('a note written offline keeps its written time and is marked as synced later', async () => {
    const clientId = randomUUID();
    const writtenAt = new Date(Date.now() - 45 * 60_000).toISOString();
    const n = (await post(`/admissions/${adm.id}/notes`, nurse, { clientId, text: 'Written while the network was down.', writtenAt }).expect(201)).body;
    expect(n).toMatchObject({ at: writtenAt, replayed: false });
    expect((await post(`/admissions/${adm.id}/notes`, nurse, { clientId, text: 'Written while the network was down.', writtenAt }).expect(201)).body.replayed).toBe(true);
    const chart = (await ctx.http().get(`${H()}/admissions/${adm.id}/chart`).set(nurse.auth()).expect(200)).body;
    expect(chart.notes.find((x: { id: string }) => x.id === n.id)).toMatchObject({ at: writtenAt, syncedLater: true });
    expect((await post(`/admissions/${adm.id}/notes`, nurse, { text: 'From the future.', writtenAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(400)).body.error.code).toBe('TIME_IN_FUTURE');
  });

  it('a dose sent twice is recorded once; the same dose recorded by another nurse is a clash, not a copy', async () => {
    const clientId = randomUUID();
    const first = (await post(`/admissions/${adm.id}/administrations`, nurse, { clientId, orderId, scheduledFor: dose, status: 'ADMINISTERED' }).expect(201)).body;
    expect((await post(`/admissions/${adm.id}/administrations`, nurse, { clientId, orderId, scheduledFor: dose, status: 'ADMINISTERED' }).expect(201)).body).toMatchObject({ id: first.id, replayed: true });
    // Nurse 2 was offline and recorded the same dose: it must reach a person, not be swallowed.
    const clash = await post(`/admissions/${adm.id}/administrations`, nurse2, { clientId: randomUUID(), orderId, scheduledFor: dose, status: 'ADMINISTERED' }).expect(409);
    expect(clash.body.error.code).toBe('DOSE_ALREADY_RECORDED');
    expect(await ctx.prisma.medicationAdministration.count({ where: { orderId } })).toBe(1);
  });

  it('refuses an entry id reused on another patient', async () => {
    const clientId = randomUUID();
    await post(`/admissions/${adm.id}/observations`, nurse, { clientId, pulse: 70 }).expect(201);
    expect((await post(`/admissions/${other.id}/observations`, nurse, { clientId, pulse: 70 }).expect(409)).body.error.code).toBe('CLIENT_ID_REUSED');
  });

  it('a replay still needs the right to see the patient', async () => {
    const clientId = randomUUID();
    await post(`/admissions/${other.id}/observations`, nurse, { clientId, pulse: 71 }).expect(201);
    await post(`/admissions/${other.id}/observations`, nurse2, { clientId, pulse: 71 }).expect(403);
  });

  it('the id alone is not an observation', async () => {
    await post(`/admissions/${adm.id}/observations`, nurse, { clientId: randomUUID() }).expect(400);
    await post(`/admissions/${adm.id}/observations`, nurse, { clientId: 'not-a-uuid', pulse: 70 }).expect(400);
  });
});
