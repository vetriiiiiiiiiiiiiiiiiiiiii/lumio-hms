import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, nextPhone, portalPatient, setupClinic, type Actor, type Clinic } from './helpers/scheduling';

/** New-patient health questions: asked at reception or answered online, seen by clinicians, counted in allergy checks. */
describe('Patient health questions (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let nurse: Actor;
  let pharmacist: Actor;
  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const post = (path: string, a: Actor, body: object = {}) => ctx.http().post(`${H()}${path}`).set(a.auth()).send(body);
  const answers = { hasAllergies: 'YES', allergies: ['Penicillin', 'penicillin', 'Peanuts'], conditions: ['DIABETES', 'DIABETES'], currentMedicines: 'Metformin 500 mg', bloodGroup: 'O+', tobacco: 'NEVER' };
  let n = 0;
  const register = (health?: object, over: object = {}) => {
    n += 1;
    const letter = String.fromCharCode(64 + n);
    return post('/patients', c.reception, { fullName: `Health ${letter}${letter}${letter} Tester`, dateOfBirth: `19${60 + n}-0${1 + (n % 9)}-11`, gender: 'FEMALE', phone: nextPhone(), consentConfirmed: true, ...(health ? { health } : {}), ...over });
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    const role = async (r: string) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: [r] }] }));
    nurse = await role('NURSE');
    pharmacist = await role('PHARMACIST');
  });
  afterAll(() => ctx.close());

  describe('at reception', () => {
    let patientId: string;
    let visitId: string;

    it('saves the answers with the registration, without repeats, and audits it without the answers', async () => {
      patientId = (await register(answers).expect(201)).body.patient.id;
      const row = await ctx.prisma.patientHealthProfile.findUniqueOrThrow({ where: { patientId } });
      expect(row).toMatchObject({ allergies: ['Penicillin', 'Peanuts'], conditions: ['DIABETES'], bloodGroup: 'O+', answeredVia: 'STAFF', updatedById: c.reception.user.id });
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'patient.registered', entityId: patientId } });
      expect(audit.metadata).toMatchObject({ healthQuestions: true });
      expect(JSON.stringify(audit.metadata)).not.toMatch(/penicillin|metformin/i);
    });

    it('registers without answers when the patient skips them', async () => {
      const id = (await register().expect(201)).body.patient.id;
      expect(await ctx.prisma.patientHealthProfile.findUnique({ where: { patientId: id } })).toBeNull();
    });

    it.each<[object, string]>([
      [{ hasAllergies: 'YES' }, 'yes without saying what'],
      [{ hasAllergies: 'NO', allergies: ['Dust'] }, 'no, with a list'],
      [{ allergies: ['Dust'] }, 'a list without an answer'],
      [{ conditions: ['MADE_UP'] }, 'an unknown condition'],
      [{ bloodGroup: 'Z+' }, 'an unknown blood group'],
    ])('refuses %j (%s) and creates nothing', async (health, _why) => {
      const before = await ctx.prisma.patient.count();
      await register(health).expect(400);
      expect(await ctx.prisma.patient.count()).toBe(before);
    });

    it('reception cannot read or change the answers afterwards', async () => {
      await ctx.http().get(`${H()}/patients/${patientId}/health-profile`).set(c.reception.auth()).expect(403);
      await ctx.http().put(`${H()}/patients/${patientId}/health-profile`).set(c.reception.auth()).send(answers).expect(403);
      const profile = await ctx.http().get(`${H()}/patients/${patientId}`).set(c.reception.auth()).expect(200);
      expect(JSON.stringify(profile.body)).not.toMatch(/penicillin|metformin/i);
    });

    it('a doctor with no care relationship cannot read them', async () => {
      const r = await ctx.http().get(`${H()}/patients/${patientId}/health-profile`).set(c.doc.auth()).expect(403);
      expect(r.body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
    });

    it('the treating doctor sees them in the consultation', async () => {
      const v = await post('/appointments', c.reception, { patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201);
      visitId = v.body.visit.id;
      const ws = await ctx.http().get(`${H()}/visits/${visitId}/consultation-workspace`).set(c.doc.auth()).expect(200);
      expect(ws.body.patient.healthProfile).toMatchObject({ allergies: ['Penicillin', 'Peanuts'], conditionLabels: ['Diabetes (sugar)'], currentMedicines: 'Metformin 500 mg', answeredVia: 'STAFF' });
      expect(ws.body.patient.allergies).toEqual([]);
    });

    it('a reported allergy stops the prescription until the doctor gives a reason, and warns the pharmacist', async () => {
      const con = (await post(`/visits/${visitId}/consultation`, c.doc).expect(201)).body;
      const rx = (await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [{ medicineName: 'Penicillin V', dose: '1 tablet', route: 'Oral', frequency: 'Twice a day', durationDays: 5, quantity: 10 }] }).expect(201)).body;
      const refused = await post(`/prescriptions/${rx.id}/finalize`, c.doc).expect(409);
      expect(refused.body.error.code).toBe('ALLERGY_CONFLICT');
      await post(`/prescriptions/${rx.id}/finalize`, c.doc, { overrideAllergyReason: 'Tolerated last year, patient unsure' }).expect(201);
      const print = await ctx.http().get(`${H()}/prescriptions/${rx.id}/print`).set(c.doc.auth()).expect(200);
      expect(print.body.allergies.map((a: { allergen: string }) => a.allergen)).toContain('Penicillin');
      await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospA.id, code: 'PHARM', name: 'Pharmacy', type: 'PHARMACY' } });
      const token = await post('/pharmacy/dispensations', pharmacist, { prescriptionId: rx.id }).expect(201);
      const assist = await ctx.http().get(`${H()}/pharmacy/dispensations/${token.body.id}/assist`).set(pharmacist.auth()).expect(200);
      expect(assist.body.allergies.map((a: { allergen: string }) => a.allergen)).toEqual(['Penicillin', 'Peanuts']);
      expect(JSON.stringify(assist.body.items ?? assist.body.lines)).toContain('Penicillin');
    });

    it('a nurse corrects the answers; the change is audited', async () => {
      const r = await ctx.http().put(`${H()}/patients/${patientId}/health-profile`).set(nurse.auth()).send({ hasAllergies: 'NO', conditions: ['ASTHMA'] }).expect(200);
      expect(r.body.profile).toMatchObject({ hasAllergies: 'NO', allergies: [], conditions: ['ASTHMA'], bloodGroup: null });
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.health_profile_updated', entityId: patientId } })).toBe(1);
    });

    it('the database itself refuses allergies beside the answer “no”', async () => {
      await expect(ctx.prisma.patientHealthProfile.update({ where: { patientId }, data: { allergies: ['Dust'] } })).rejects.toThrow();
    });
  });

  describe('merging two records of one person', () => {
    it('keeps the allergies and conditions of both', async () => {
      const a = (await register({ hasAllergies: 'YES', allergies: ['Aspirin'], conditions: ['ASTHMA'] }).expect(201)).body.patient.id;
      const b = (await register({ hasAllergies: 'YES', allergies: ['aspirin', 'Latex'], conditions: ['THYROID'], bloodGroup: 'B+' }).expect(201)).body.patient.id;
      const staff = c.doctor.staffId;
      await ctx.prisma.allergy.create({ data: { patientId: b, hospitalId: c.hospA.id, recordedById: staff, allergen: 'Sulfa', category: 'DRUG' } });
      const m = (await post('/patient-merges', c.reception, { survivingPatientId: a, mergedPatientId: b, reason: 'Same person registered twice' }).expect(201)).body;
      await post(`/patient-merges/${m.id}/decision`, c.admin, { decision: 'APPROVE' }).expect(201);
      expect(await ctx.prisma.patientHealthProfile.findUniqueOrThrow({ where: { patientId: a } })).toMatchObject({ allergies: ['Aspirin', 'Latex'], conditions: ['ASTHMA', 'THYROID'], bloodGroup: 'B+' });
      expect((await ctx.prisma.allergy.findMany({ where: { patientId: a } })).map((x) => x.allergen)).toEqual(['Sulfa']);
    });

    it('moves the answers when only the closed record has them', async () => {
      const a = (await register().expect(201)).body.patient.id;
      const b = (await register({ hasAllergies: 'YES', allergies: ['Latex'] }).expect(201)).body.patient.id;
      const m = (await post('/patient-merges', c.reception, { survivingPatientId: a, mergedPatientId: b, reason: 'Same person registered twice' }).expect(201)).body;
      await post(`/patient-merges/${m.id}/decision`, c.admin, { decision: 'APPROVE' }).expect(201);
      expect((await ctx.prisma.patientHealthProfile.findUniqueOrThrow({ where: { patientId: a } })).allergies).toEqual(['Latex']);
    });
  });

  describe('on the patient website', () => {
    const url = `${API}/patients/me/health-profile`;

    it('starts empty, saves the answers with contact details, and keeps details left blank', async () => {
      const p = await portalPatient(ctx);
      expect((await ctx.http().get(url).set(p.auth()).expect(200)).body).toEqual({ profile: null });
      await ctx.http().put(url).set(p.auth()).send({ ...answers, gender: 'FEMALE', city: 'Chennai', postalCode: '600001', emergencyContactName: 'Ravi', emergencyContactPhone: nextPhone(), emergencyContactRelationship: 'Husband' }).expect(200);
      await ctx.http().put(url).set(p.auth()).send({ hasAllergies: 'NO', emergencyContactName: 'Mala', emergencyContactPhone: nextPhone() }).expect(200);
      const row = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p.patientId }, include: { healthProfile: true, contacts: { where: { type: 'EMERGENCY_CONTACT' } } } });
      expect(row).toMatchObject({ gender: 'FEMALE', city: 'Chennai', postalCode: '600001', healthProfile: { hasAllergies: 'NO', allergies: [], answeredVia: 'PATIENT' } });
      expect(row.contacts.map((x) => x.name)).toEqual(['Mala']);
    });

    it('needs both the name and the phone of the emergency contact', async () => {
      const p = await portalPatient(ctx);
      await ctx.http().put(url).set(p.auth()).send({ emergencyContactName: 'Ravi' }).expect(400);
    });

    it('answers for a family member, never for another account', async () => {
      const p = await portalPatient(ctx);
      const other = await portalPatient(ctx);
      const son = (await ctx.http().post(`${API}/patients/me/profiles`).set(p.auth()).send({ fullName: 'Kavin Kumar', dateOfBirth: '2015-03-04', gender: 'MALE', relationship: 'SON', confirmAuthority: true }).expect(201)).body.id;
      await ctx.http().put(url).set({ ...p.auth(), 'X-Lumio-Profile': son }).send({ hasAllergies: 'YES', allergies: ['Eggs'] }).expect(200);
      expect((await ctx.prisma.patientHealthProfile.findUniqueOrThrow({ where: { patientId: son } })).allergies).toEqual(['Eggs']);
      expect(await ctx.prisma.patientHealthProfile.findUnique({ where: { patientId: p.patientId } })).toBeNull();
      await ctx.http().get(url).set({ ...other.auth(), 'X-Lumio-Profile': son }).expect(404);
      await ctx.http().put(url).set({ ...other.auth(), 'X-Lumio-Profile': son }).send({ hasAllergies: 'NO' }).expect(404);
      await ctx.http().get(url).expect(401);
    });
  });
});
