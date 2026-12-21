import { API, createTestApp, type TestContext } from './helpers/app';
import { openSlots, portalPatient, setupClinic, type Clinic } from './helpers/scheduling';

type Portal = Awaited<ReturnType<typeof portalPatient>>;

/**
 * Family profiles: one portal account (one mobile number) manages up to three patients, for example
 * father, mother and son. Each is a separate patient; the account books for and reads the records of
 * the profile it names in X-Lumio-Profile, and only its own profiles.
 */
describe('Family profiles on one mobile number (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let holder: Portal;
  let other: Portal;
  let phone: string;
  let slots: string[];
  const member = { fullName: 'Arjun Kumar', dateOfBirth: '2012-03-04', gender: 'MALE', relationship: 'SON', confirmAuthority: true };
  const add = (who: Portal, body: object) => ctx.http().post(`${API}/patients/me/profiles`).set(who.auth()).send(body);
  const as = (who: Portal, profileId?: string) => (profileId ? { ...who.auth(), 'X-Lumio-Profile': profileId } : who.auth());

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    holder = await portalPatient(ctx);
    other = await portalPatient(ctx);
    phone = (await ctx.prisma.user.findUniqueOrThrow({ where: { id: holder.userId } })).phone!;
    slots = await openSlots(ctx, c);
  });
  afterAll(() => ctx.close());

  let sonId: string;
  let wifeId: string;

  it('adds a family member as a new patient sharing the holder’s mobile number', async () => {
    const res = await add(holder, member).expect(201);
    expect(res.body).toMatchObject({ fullName: 'Arjun Kumar', relationship: 'SON', dateOfBirth: '2012-03-04', gender: 'MALE' });
    expect(res.body.globalPatientId).toMatch(/^LUM-P-\d{6}$/);
    sonId = res.body.id;
    const son = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: sonId }, include: { contacts: true, portalAccount: true } });
    expect(son.contacts.map((x) => [x.type, x.normalizedValue])).toEqual([['PHONE', phone]]);
    expect(son.portalAccount).toMatchObject({ userId: holder.userId, relationship: 'SON' });
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'patient.family_profile_added', entityId: sonId } });
    expect(audit).toMatchObject({ actorUserId: holder.userId });
  });

  it('refuses the same person twice, a missing confirmation and a future date of birth', async () => {
    expect((await add(holder, member).expect(409)).body.error.code).toBe('FAMILY_PROFILE_EXISTS');
    await add(holder, { ...member, fullName: 'Someone Else', confirmAuthority: false }).expect(400);
    await add(holder, { ...member, fullName: 'Someone Else', dateOfBirth: '2999-01-01' }).expect(400);
  });

  it('allows three profiles in all, even when two are added at the same moment', async () => {
    const [a, b] = await Promise.all([
      add(holder, { ...member, fullName: 'Priya Kumar', dateOfBirth: '1990-07-08', gender: 'FEMALE', relationship: 'SPOUSE' }),
      add(holder, { ...member, fullName: 'Raman Kumar', dateOfBirth: '1958-01-02', relationship: 'FATHER' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.error.code).toBe('FAMILY_PROFILE_LIMIT');
    wifeId = (a.status === 201 ? a : b).body.id;
    expect((await add(holder, { ...member, fullName: 'Fourth Person', dateOfBirth: '2015-01-01' }).expect(409)).body.error.code).toBe('FAMILY_PROFILE_LIMIT');
    expect(await ctx.prisma.patientPortalAccount.count({ where: { userId: holder.userId } })).toBe(3);
  });

  it('lists the profiles, holder first, in /auth/me and /patients/me/profiles', async () => {
    const me = await ctx.http().get(`${API}/auth/me`).set(holder.auth()).expect(200);
    expect(me.body.patient.id).toBe(holder.patientId);
    expect(me.body.profiles.map((p: { id: string; relationship: string }) => [p.id, p.relationship])[0]).toEqual([holder.patientId, 'SELF']);
    expect(me.body.profiles).toHaveLength(3);
    const list = await ctx.http().get(`${API}/patients/me/profiles`).set(holder.auth()).expect(200);
    expect(list.body.map((p: { id: string }) => p.id).sort()).toEqual([holder.patientId, sonId, wifeId].sort());
  });

  it('books for the chosen family member, and each profile sees only its own appointments', async () => {
    const h = await ctx.http().post(`${API}/patients/me/appointment-holds`).set(as(holder, sonId)).send({ hospitalId: c.hospA.id, doctorStaffId: c.doctor.staffId, startAt: slots[0] }).expect(201);
    // A hold made for the son cannot be confirmed as the holder.
    await ctx.http().post(`${API}/patients/me/appointments`).set(as(holder)).send({ holdId: h.body.holdId, reason: 'Fever for 3 days' }).expect(404);
    // The reason is required for a new booking.
    const noReason = await ctx.http().post(`${API}/patients/me/appointments`).set(as(holder, sonId)).send({ holdId: h.body.holdId }).expect(400);
    expect(noReason.body.error.details).toEqual([{ path: 'reason', message: expect.any(String) }]);
    const booked = await ctx.http().post(`${API}/patients/me/appointments`).set(as(holder, sonId)).send({ holdId: h.body.holdId, reason: 'Fever for 3 days' }).expect(201);
    const appt = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: booked.body.id } });
    expect(appt).toMatchObject({ patientId: sonId, source: 'WEB', reason: 'Fever for 3 days' });

    const sons = await ctx.http().get(`${API}/patients/me/appointments`).set(as(holder, sonId)).expect(200);
    expect(sons.body.upcoming.map((a: { id: string }) => a.id)).toContain(booked.body.id);
    const own = await ctx.http().get(`${API}/patients/me/appointments`).set(as(holder)).expect(200);
    expect([...own.body.upcoming, ...own.body.past].map((a: { id: string }) => a.id)).not.toContain(booked.body.id);
    const profile = await ctx.http().get(`${API}/patients/me`).set(as(holder, sonId)).expect(200);
    expect(profile.body.id).toBe(sonId);
  });

  it('never opens another account’s profile, and refuses a malformed profile id', async () => {
    await ctx.http().get(`${API}/patients/me`).set(as(other, sonId)).expect(404);
    await ctx.http().get(`${API}/patients/me/appointments`).set(as(other, sonId)).expect(404);
    await ctx.http().get(`${API}/patients/me/invoices`).set(as(other, sonId)).expect(404);
    expect((await ctx.http().get(`${API}/patients/me`).set(as(holder, 'not-a-uuid')).expect(400)).body.error.code).toBe('PROFILE_INVALID');
    // Staff routes ignore it: reception still works as usual.
    await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).query({ q: 'Kumar' }).set({ ...c.reception.auth(), 'X-Lumio-Profile': sonId }).expect(200);
  });

  it('signs in with the mobile number and keeps one account per number', async () => {
    const lg = await ctx.http().post(`${API}/auth/login`).send({ email: phone, password: 'patient-password-123' }).expect(200);
    expect(lg.body.accessToken).toEqual(expect.any(String));
    await ctx.http().post(`${API}/auth/login`).send({ email: phone, password: 'wrong-password-123' }).expect(401);
    const dup = await ctx.http().post(`${API}/auth/register`).send({ fullName: 'Second Account', dateOfBirth: '1991-01-01', email: `dup-${Date.now()}@lumio.test`, phone, password: 'patient-password-123', acceptTerms: true }).expect(409);
    expect(dup.body.error.code).toBe('AUTH_PHONE_IN_USE');
    expect(dup.body.error.details).toEqual([{ path: 'phone', message: expect.any(String) }]);
  });

  it('shows reception every profile on the number, with how each relates to the account holder', async () => {
    const res = await ctx.http().get(`${API}/hospitals/${c.hospA.id}/patients`).query({ q: phone }).set(c.reception.auth()).expect(200);
    const rows = (res.body.items ?? res.body.patients ?? res.body) as Array<{ id: string; familyRelationship: string | null }>;
    const rel = new Map(rows.map((r) => [r.id, r.familyRelationship]));
    expect(rel.get(holder.patientId)).toBe('SELF');
    expect(rel.get(sonId)).toBe('SON');
    expect(rel.get(wifeId)).toMatch(/^(SPOUSE|FATHER)$/);
  });
});
