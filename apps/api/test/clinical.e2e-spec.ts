import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, openSlots, portalPatient, setupClinic, tomorrowLocal, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 3: OPD consultation, clinical records, prescriptions, care plan, timeline, portal. */
describe('Clinical records (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let nurse: Actor;
  let doctorB: Actor;
  const H = () => `${API}/hospitals/${c.hospA.id}`;
  const get = (p: string, a: Actor) => ctx.http().get(`${H()}${p}`).set(a.auth());
  const post = (p: string, a: Actor, body: unknown = {}) => ctx.http().post(`${H()}${p}`).set(a.auth()).send(body as object);
  const patch = (p: string, a: Actor, body: unknown) => ctx.http().patch(`${H()}${p}`).set(a.auth()).send(body as object);
  const put = (p: string, a: Actor, body: unknown) => ctx.http().put(`${H()}${p}`).set(a.auth()).send(body as object);

  /** Walk-in through reception: returns the visit id (checked in, token assigned). */
  const walkIn = async (patientId: string, doctorStaffId = c.doctor.staffId, departmentId = c.cardio.id) => {
    const res = await post('/appointments', c.reception, { patientId, doctorStaffId, departmentId, source: 'WALK_IN' });
    if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
    return { visitId: res.body.visit.id as string, appointmentId: res.body.id as string };
  };
  const startConsult = async (visitId: string, a: Actor = c.doc) => (await post(`/visits/${visitId}/consultation`, a).expect(201)).body as { id: string };
  const med = (name = 'Paracetamol', extra: Record<string, unknown> = {}) => ({ medicineName: name, strength: '500 mg', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: 'Three times a day', durationDays: 5, quantity: 15, timing: 'AFTER_FOOD', ...extra });

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    nurse = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['NURSE'] }] }));
    doctorB = await actor(ctx, c.doctorB.user);
  });
  afterAll(() => ctx.close());

  // ───────────────────────── Consultation lifecycle ─────────────────────────
  describe('consultation lifecycle', () => {
    let patientId: string;
    let visitId: string;
    let appointmentId: string;
    let consultationId: string;

    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId, appointmentId } = await walkIn(patientId));
    });

    it('lists the checked-in patient on the doctor worklist without a consultation yet', async () => {
      const res = await get('/doctor/worklist', c.doc).expect(200);
      const row = res.body.visits.find((v: { visitId: string }) => v.visitId === visitId);
      expect(row).toBeDefined();
      expect(row.consultation).toBeNull();
      expect(row.appointment.status).toBe('CHECKED_IN');
    });

    it('does not show the patient on another doctor\'s worklist', async () => {
      const res = await get('/doctor/worklist', c.doc2).expect(200);
      expect(res.body.visits.find((v: { visitId: string }) => v.visitId === visitId)).toBeUndefined();
    });

    it('refuses to let another doctor start the consultation', async () => {
      const res = await post(`/visits/${visitId}/consultation`, c.doc2).expect(403);
      expect(res.body.error.code).toBe('NOT_TREATING_DOCTOR');
    });

    it('refuses reception (no consultation.write)', async () => {
      await post(`/visits/${visitId}/consultation`, c.reception).expect(403);
    });

    it('refuses a nurse (no consultation.write)', async () => {
      await post(`/visits/${visitId}/consultation`, nurse).expect(403);
    });

    it('starts the consultation and moves the appointment into consultation', async () => {
      const body = await startConsult(visitId);
      consultationId = body.id;
      expect(body).toMatchObject({ status: 'DRAFT', version: 1 });
      const a = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
      expect(a.status).toBe('IN_CONSULTATION');
    });

    it('is idempotent: starting again returns the same consultation', async () => {
      const again = await startConsult(visitId);
      expect(again.id).toBe(consultationId);
      expect(await ctx.prisma.consultation.count({ where: { visitId } })).toBe(1);
    });

    it('rejects an empty draft save', async () => {
      await patch(`/consultations/${consultationId}`, c.doc, {}).expect(400);
    });

    it('rejects an over-long chief complaint', async () => {
      await patch(`/consultations/${consultationId}`, c.doc, { chiefComplaint: 'x'.repeat(501) }).expect(400);
    });

    it('lets only the treating doctor save the draft', async () => {
      const res = await patch(`/consultations/${consultationId}`, c.doc2, { chiefComplaint: 'Headache' }).expect(403);
      expect(res.body.error.code).toBe('NOT_TREATING_DOCTOR');
    });

    it('cannot finalize without a chief complaint', async () => {
      const res = await post(`/consultations/${consultationId}/finalize`, c.doc).expect(400);
      expect(res.body.error.code).toBe('CONSULTATION_INCOMPLETE');
    });

    it('saves the draft fields', async () => {
      const res = await patch(`/consultations/${consultationId}`, c.doc, {
        chiefComplaint: 'Chest discomfort on exertion',
        historyOfPresentIllness: 'Two weeks, relieved by rest',
        examinationFindings: 'BP 150/95, no murmurs',
      }).expect(200);
      expect(res.body.chiefComplaint).toBe('Chest discomfort on exertion');
      expect(res.body.status).toBe('DRAFT');
    });

    it('clears a field with null', async () => {
      const res = await patch(`/consultations/${consultationId}`, c.doc, { pastHistory: null }).expect(200);
      expect(res.body.pastHistory).toBeNull();
    });

    it('still needs an assessment or diagnosis to finalize', async () => {
      const res = await post(`/consultations/${consultationId}/finalize`, c.doc).expect(400);
      expect(res.body.error.message).toMatch(/assessment or a diagnosis/);
    });

    it('rejects an invalid ICD-10 code', async () => {
      await post(`/consultations/${consultationId}/diagnoses`, c.doc, { description: 'Hypertension', icdCode: '1234' }).expect(400);
    });

    let dx1: string;
    let dx2: string;
    it('adds a primary diagnosis with an ICD-10 code (upper-cased)', async () => {
      const res = await post(`/consultations/${consultationId}/diagnoses`, c.doc, { description: 'Essential hypertension', icdCode: 'i10', type: 'FINAL', isPrimary: true }).expect(201);
      dx1 = res.body.id;
      expect(res.body).toMatchObject({ icdCode: 'I10', isPrimary: true, status: 'ACTIVE' });
    });

    it('moves "primary" when another primary diagnosis is added', async () => {
      const res = await post(`/consultations/${consultationId}/diagnoses`, c.doc, { description: 'Stable angina', icdCode: 'I20.8', isPrimary: true }).expect(201);
      dx2 = res.body.id;
      const first = await ctx.prisma.diagnosis.findUniqueOrThrow({ where: { id: dx1 } });
      expect(first.isPrimary).toBe(false);
    });

    it('needs a reason to mark a diagnosis entered in error', async () => {
      await patch(`/diagnoses/${dx2}`, c.doc, { status: 'ENTERED_IN_ERROR' }).expect(400);
    });

    it('marks a diagnosis entered in error with a reason and clears primary', async () => {
      const res = await patch(`/diagnoses/${dx2}`, c.doc, { status: 'ENTERED_IN_ERROR', statusReason: 'Wrong patient selected' }).expect(200);
      expect(res.body).toMatchObject({ status: 'ENTERED_IN_ERROR', isPrimary: false });
    });

    it('refuses further changes to an entered-in-error diagnosis', async () => {
      const res = await patch(`/diagnoses/${dx2}`, c.doc, { status: 'ACTIVE' }).expect(409);
      expect(res.body.error.code).toBe('RECORD_CLOSED');
    });

    let rxId: string;
    it('blocks finalizing while a draft prescription is open', async () => {
      rxId = (await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [med('Amlodipine', { strength: '5 mg', frequency: 'Once daily', durationDays: 30, quantity: 30 })] }).expect(201)).body.id;
      const res = await post(`/consultations/${consultationId}/finalize`, c.doc).expect(409);
      expect(res.body.error.code).toBe('DRAFT_PRESCRIPTION_OPEN');
    });

    it('finalizes the consultation after the prescription is finalized', async () => {
      await post(`/prescriptions/${rxId}/finalize`, c.doc).expect(201);
      const res = await post(`/consultations/${consultationId}/finalize`, c.doc, { releasedToPatient: true }).expect(201);
      expect(res.body).toMatchObject({ status: 'FINALIZED', version: 1 });
      expect(res.body.finalizedAt).toBeTruthy();
    });

    it('completes the appointment and the visit', async () => {
      const a = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
      const v = await ctx.prisma.visit.findUniqueOrThrow({ where: { id: visitId } });
      expect(a.status).toBe('COMPLETED');
      expect(v.status).toBe('COMPLETED');
    });

    it('writes version 1 with the diagnoses, an audit row and an outbox event', async () => {
      const versions = await ctx.prisma.consultationVersion.findMany({ where: { consultationId } });
      expect(versions).toHaveLength(1);
      // The entered-in-error diagnosis is not part of the finalized record.
      expect((versions[0]!.snapshot as { diagnoses: unknown[] }).diagnoses).toHaveLength(1);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'consultation.finalized', entityId: consultationId } })).toBe(1);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'consultation.finalized', aggregateId: consultationId } })).toBe(1);
    });

    it('cannot finalize twice', async () => {
      const res = await post(`/consultations/${consultationId}/finalize`, c.doc).expect(409);
      expect(res.body.error.code).toBe('CONSULTATION_FINALIZED');
    });

    it('rejects draft saves after finalizing', async () => {
      const res = await patch(`/consultations/${consultationId}`, c.doc, { plan: 'changed' }).expect(409);
      expect(res.body.error.code).toBe('CONSULTATION_FINALIZED');
    });

    it('rejects new diagnoses after finalizing', async () => {
      await post(`/consultations/${consultationId}/diagnoses`, c.doc, { description: 'Late add' }).expect(409);
    });

    it('rejects changing diagnosis type after finalizing but allows resolving', async () => {
      await patch(`/diagnoses/${dx1}`, c.doc, { type: 'PROVISIONAL' }).expect(409);
      await patch(`/diagnoses/${dx1}`, c.doc, { status: 'RESOLVED' }).expect(200);
    });

    it('the database refuses a silent rewrite of a finalized consultation', async () => {
      await expect(ctx.prisma.consultation.update({ where: { id: consultationId }, data: { assessment: 'tampered' } })).rejects.toThrow(/amendment/);
    });

    it('the database refuses to delete a consultation', async () => {
      await expect(ctx.prisma.consultation.delete({ where: { id: consultationId } })).rejects.toThrow();
    });

    it('amendment needs a reason', async () => {
      await post(`/consultations/${consultationId}/amend`, c.doc, { assessment: 'Hypertension, uncontrolled' }).expect(400);
    });

    it('amendment with no real change is rejected', async () => {
      const res = await post(`/consultations/${consultationId}/amend`, c.doc, { chiefComplaint: 'Chest discomfort on exertion', reason: 'No change really' }).expect(400);
      expect(res.body.error.code).toBe('NO_CHANGES');
    });

    it('another doctor cannot amend', async () => {
      await post(`/consultations/${consultationId}/amend`, c.doc2, { assessment: 'x', reason: 'Trying to amend' }).expect(403);
    });

    it('amends and creates version 2 with the reason', async () => {
      const res = await post(`/consultations/${consultationId}/amend`, c.doc, { assessment: 'Hypertension, uncontrolled', reason: 'Assessment was left blank' }).expect(201);
      expect(res.body.version).toBe(2);
      const v = await get(`/consultations/${consultationId}/versions`, c.doc).expect(200);
      expect(v.body).toHaveLength(2);
      expect(v.body[1]).toMatchObject({ version: 2, reason: 'Assessment was left blank' });
      expect(v.body[0].snapshot.assessment).toBeNull();
      expect(v.body[1].snapshot.assessment).toBe('Hypertension, uncontrolled');
    });

    it('the database refuses to edit or delete a version', async () => {
      const v = await ctx.prisma.consultationVersion.findFirstOrThrow({ where: { consultationId } });
      await expect(ctx.prisma.consultationVersion.update({ where: { id: v.id }, data: { reason: 'x' } })).rejects.toThrow();
      await expect(ctx.prisma.consultationVersion.delete({ where: { id: v.id } })).rejects.toThrow();
    });

    it('cannot start a consultation on a closed visit', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      await ctx.prisma.visit.update({ where: { id: w.visitId }, data: { status: 'CANCELLED' } });
      const res = await post(`/visits/${w.visitId}/consultation`, c.doc).expect(409);
      expect(res.body.error.code).toBe('VISIT_CLOSED');
    });

    it('finalizes with an assessment and no diagnosis', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const con = await startConsult(w.visitId);
      await patch(`/consultations/${con.id}`, c.doc, { chiefComplaint: 'Fever', assessment: 'Viral fever' }).expect(200);
      await post(`/consultations/${con.id}/finalize`, c.doc).expect(201);
    });
  });

  // ───────────────────────── Access control ─────────────────────────
  describe('care relationship and break-glass', () => {
    let patientId: string;
    let visitId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
      await startConsult(visitId);
    });

    it('the treating doctor opens the workspace', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc).expect(200);
      expect(res.body.permissions).toMatchObject({ canWrite: true, canPrescribe: true, canFinalizePrescription: true, canRecordVitals: true });
      expect(res.body.patient.id).toBe(patientId);
    });

    it('a doctor with no care relationship is refused', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc2).expect(403);
      expect(res.body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
    });

    it('a too-short break-glass reason is rejected', async () => {
      await get(`/visits/${visitId}/consultation-workspace?breakGlassReason=short`, c.doc2).expect(400);
    });

    it('break-glass with a reason opens it read-only and is audited', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc2).query({ breakGlassReason: 'Covering for Dr Meena in an emergency' }).expect(200);
      expect(res.body.permissions.canWrite).toBe(false);
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'clinical.break_glass', entityId: patientId, actorUserId: c.doctor2.user.id } });
      expect(audit).not.toBeNull();
      expect((audit!.metadata as { breakGlassReason: string }).breakGlassReason).toMatch(/Covering/);
    });

    it('normal reads are audited too', async () => {
      expect(await ctx.prisma.auditLog.count({ where: { action: 'clinical.read', entityId: patientId, actorUserId: c.doctor.user.id } })).toBeGreaterThan(0);
    });

    it('reception cannot read clinical records', async () => {
      await get(`/visits/${visitId}/consultation-workspace`, c.reception).expect(403);
      await get(`/patients/${patientId}/timeline`, c.reception).expect(403);
      await get(`/patients/${patientId}/vitals`, c.reception).expect(403);
    });

    it('the hospital admin cannot read clinical records', async () => {
      await get(`/patients/${patientId}/timeline`, c.admin).expect(403);
    });

    it('a doctor of another hospital cannot reach this hospital at all', async () => {
      await get(`/visits/${visitId}/consultation-workspace`, doctorB).expect(403);
    });

    it('a visit id from another hospital is not found here', async () => {
      const pB = await createPatient(ctx.prisma);
      const res = await ctx.http().post(`${API}/hospitals/${c.hospB.id}/appointments`).set(c.receptionB.auth()).send({ patientId: pB.id, doctorStaffId: c.doctorB.staffId, departmentId: c.deptB.id, source: 'WALK_IN' }).expect(201);
      await get(`/visits/${res.body.visit.id}/consultation-workspace`, c.doc).expect(404);
    });

    it('a future appointment creates a care relationship', async () => {
      const p = await createPatient(ctx.prisma);
      const slot = (await openSlots(ctx, c, tomorrowLocal(), c.doctor2.staffId))[3]!;
      await post('/appointments', c.reception, { patientId: p.id, doctorStaffId: c.doctor2.staffId, startAt: slot, source: 'PHONE' }).expect(201);
      await get(`/patients/${p.id}/timeline`, c.doc2).expect(200);
      await get(`/patients/${p.id}/timeline`, c.doc).expect(403);
    });

    it('unknown patient is 404', async () => {
      await get(`/patients/00000000-0000-4000-8000-000000000000/timeline`, c.doc).expect(404);
    });
  });

  // ───────────────────────── Vitals ─────────────────────────
  describe('vitals', () => {
    let patientId: string;
    let visitId: string;
    let vitalId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
    });

    it('a nurse records triage vitals on the visit; BMI is derived', async () => {
      const res = await post(`/patients/${patientId}/vitals`, nurse, { visitId, temperatureC: 37.8, pulseBpm: 96, systolicMmHg: 150, diastolicMmHg: 95, spo2Percent: 97, weightKg: 70, heightCm: 170 }).expect(201);
      vitalId = res.body.id;
      expect(res.body).toMatchObject({ temperatureC: 37.8, pulseBpm: 96, bmi: 24.2, enteredInError: false });
    });

    it('the doctor records vitals too', async () => {
      await post(`/patients/${patientId}/vitals`, c.doc, { visitId, pulseBpm: 88 }).expect(201);
    });

    it.each([
      [{ systolicMmHg: 120 }, 'one BP value'],
      [{ systolicMmHg: 80, diastolicMmHg: 90 }, 'systolic below diastolic'],
      [{ temperatureC: 50 }, 'temperature out of range'],
      [{ pulseBpm: 400 }, 'pulse out of range'],
      [{ spo2Percent: 101 }, 'SpO2 over 100'],
      [{ painScore: 11 }, 'pain over 10'],
      [{ notes: 'only a note' }, 'no readings'],
      [{}, 'empty'],
    ] as Array<[Record<string, unknown>, string]>)('rejects %j (%s)', async (body) => {
      await post(`/patients/${patientId}/vitals`, nurse, { visitId, ...body }).expect(400);
    });

    it('reception cannot record vitals', async () => {
      await post(`/patients/${patientId}/vitals`, c.reception, { pulseBpm: 80 }).expect(403);
    });

    it('a visit of another patient is rejected', async () => {
      const other = await createPatient(ctx.prisma);
      await post(`/patients/${other.id}/vitals`, nurse, { visitId, pulseBpm: 80 }).expect(404);
    });

    it('the treating doctor lists vitals, newest first', async () => {
      const res = await get(`/patients/${patientId}/vitals`, c.doc).expect(200);
      expect(res.body.length).toBe(2);
      expect(res.body[0].pulseBpm).toBe(88);
    });

    it('the database refuses to change a reading', async () => {
      await expect(ctx.prisma.vital.update({ where: { id: vitalId }, data: { pulseBpm: 60 } })).rejects.toThrow(/cannot be changed/);
    });

    it('the database refuses to delete a reading', async () => {
      await expect(ctx.prisma.vital.delete({ where: { id: vitalId } })).rejects.toThrow(/never deleted/);
    });

    it('marking in error needs a reason', async () => {
      await post(`/vitals/${vitalId}/entered-in-error`, nurse, { reason: 'x' }).expect(400);
    });

    it('marks a reading entered in error', async () => {
      const res = await post(`/vitals/${vitalId}/entered-in-error`, nurse, { reason: 'Recorded on the wrong patient' }).expect(201);
      expect(res.body).toMatchObject({ enteredInError: true, errorReason: 'Recorded on the wrong patient' });
    });

    it('cannot mark it twice', async () => {
      const res = await post(`/vitals/${vitalId}/entered-in-error`, nurse, { reason: 'Again for the test' }).expect(409);
      expect(res.body.error.code).toBe('RECORD_CLOSED');
    });

    it('rejects vitals on a closed visit', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      await ctx.prisma.visit.update({ where: { id: w.visitId }, data: { status: 'COMPLETED', completedAt: new Date() } });
      const res = await post(`/patients/${p.id}/vitals`, nurse, { visitId: w.visitId, pulseBpm: 80 }).expect(409);
      expect(res.body.error.code).toBe('VISIT_CLOSED');
    });
  });

  // ───────────────────────── Allergies and history ─────────────────────────
  describe('allergies and medical history', () => {
    let patientId: string;
    let visitId: string;
    let allergyId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
    });

    it('records a drug allergy', async () => {
      const res = await post(`/patients/${patientId}/allergies`, c.doc, { allergen: 'Penicillin', category: 'DRUG', reaction: 'Rash', severity: 'SEVERE' }).expect(201);
      allergyId = res.body.id;
      expect(res.body.status).toBe('ACTIVE');
    });

    it('refuses a duplicate active allergy (case-insensitive)', async () => {
      const res = await post(`/patients/${patientId}/allergies`, nurse, { allergen: 'penicillin', category: 'DRUG' }).expect(409);
      expect(res.body.error.code).toBe('ALLERGY_EXISTS');
    });

    it('rejects an unknown category', async () => {
      await post(`/patients/${patientId}/allergies`, c.doc, { allergen: 'Dust', category: 'AIR' }).expect(400);
    });

    it('shows active allergies in the consultation banner', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc).expect(200);
      expect(res.body.patient.allergies.map((a: { allergen: string }) => a.allergen)).toEqual(['Penicillin']);
    });

    it('marks an allergy inactive; it leaves the banner and can be re-recorded', async () => {
      await post(`/allergies/${allergyId}/status`, c.doc, { status: 'INACTIVE', reason: 'Tolerated amoxicillin challenge' }).expect(201);
      const res = await get(`/patients/${patientId}/allergies`, c.doc).expect(200);
      expect(res.body).toHaveLength(0);
      const all = await get(`/patients/${patientId}/allergies?includeInactive=true`, c.doc).expect(200);
      expect(all.body).toHaveLength(1);
      await post(`/patients/${patientId}/allergies`, c.doc, { allergen: 'Penicillin', category: 'DRUG' }).expect(201);
    });

    it('RESOLVED is not a valid allergy status', async () => {
      const a = await get(`/patients/${patientId}/allergies`, c.doc).expect(200);
      await post(`/allergies/${a.body[0].id}/status`, c.doc, { status: 'RESOLVED' }).expect(400);
    });

    it('entered-in-error needs a reason', async () => {
      const a = await get(`/patients/${patientId}/allergies`, c.doc).expect(200);
      await post(`/allergies/${a.body[0].id}/status`, c.doc, { status: 'ENTERED_IN_ERROR' }).expect(400);
    });

    it('reception cannot record allergies', async () => {
      await post(`/patients/${patientId}/allergies`, c.reception, { allergen: 'Latex', category: 'OTHER' }).expect(403);
    });

    it('a doctor without a care relationship cannot record history', async () => {
      const res = await post(`/patients/${patientId}/medical-history`, c.doc2, { type: 'CONDITION', description: 'Diabetes' }).expect(403);
      expect(res.body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
    });

    it('records medical history and lists it', async () => {
      await post(`/patients/${patientId}/medical-history`, c.doc, { type: 'CONDITION', description: 'Type 2 diabetes', since: '2018' }).expect(201);
      await post(`/patients/${patientId}/medical-history`, c.doc, { type: 'SURGERY', description: 'Appendectomy' }).expect(201);
      const res = await get(`/patients/${patientId}/medical-history`, c.doc).expect(200);
      expect(res.body).toHaveLength(2);
    });

    it('shows active conditions in the consultation banner', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc).expect(200);
      expect(res.body.patient.conditions.map((x: { description: string }) => x.description)).toEqual(['Type 2 diabetes']);
    });

    it('resolves a history entry', async () => {
      const list = await get(`/patients/${patientId}/medical-history`, c.doc).expect(200);
      const s = list.body.find((x: { type: string }) => x.type === 'SURGERY');
      const res = await post(`/medical-history/${s.id}/status`, c.doc, { status: 'RESOLVED' }).expect(201);
      expect(res.body.status).toBe('RESOLVED');
    });

    it('rejects an invalid history type', async () => {
      await post(`/patients/${patientId}/medical-history`, c.doc, { type: 'GENETIC', description: 'x y' }).expect(400);
    });
  });

  // ───────────────────────── Cross-hospital sharing ─────────────────────────
  describe('cross-hospital records', () => {
    let patientId: string;
    let visitA: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId: visitA } = await walkIn(patientId));
      await post(`/patients/${patientId}/medical-history`, c.doc, { type: 'CONDITION', description: 'Asthma' }).expect(201);
      await post(`/patients/${patientId}/allergies`, c.doc, { allergen: 'Sulfa drugs', category: 'DRUG' }).expect(201);
      await post(`/patients/${patientId}/vitals`, nurse, { visitId: visitA, pulseBpm: 72 }).expect(201);
      // The same patient visits Hospital B.
      await ctx.http().post(`${API}/hospitals/${c.hospB.id}/appointments`).set(c.receptionB.auth()).send({ patientId, doctorStaffId: c.doctorB.staffId, departmentId: c.deptB.id, source: 'WALK_IN' }).expect(201);
    });
    const B = (p: string) => ctx.http().get(`${API}/hospitals/${c.hospB.id}${p}`).set(doctorB.auth());

    it('allergies recorded in Hospital A are visible in Hospital B (safety)', async () => {
      const res = await B(`/patients/${patientId}/allergies`).expect(200);
      expect(res.body.map((a: { allergen: string }) => a.allergen)).toContain('Sulfa drugs');
    });

    it('without consent, Hospital B does not see Hospital A history or vitals', async () => {
      expect((await B(`/patients/${patientId}/medical-history`).expect(200)).body).toHaveLength(0);
      expect((await B(`/patients/${patientId}/vitals`).expect(200)).body).toHaveLength(0);
    });

    it('without consent, the all-hospitals timeline stays local and says so', async () => {
      const res = await B(`/patients/${patientId}/timeline?allHospitals=true`).expect(200);
      expect(res.body.crossHospital).toBe(false);
      expect(res.body.crossHospitalRequestedButNotConsented).toBe(true);
      expect(res.body.events.every((e: { hospital: { id: string }; kind: string }) => e.hospital.id === c.hospB.id || e.kind === 'allergy')).toBe(true);
    });

    it('with consent, Hospital B sees Hospital A history, vitals and timeline', async () => {
      await ctx.prisma.patientConsent.create({ data: { patientId, type: 'CROSS_HOSPITAL_SHARING', status: 'GRANTED', version: '1', grantedAt: new Date(), source: 'RECEPTION' } });
      expect((await B(`/patients/${patientId}/medical-history`).expect(200)).body).toHaveLength(1);
      expect((await B(`/patients/${patientId}/vitals`).expect(200)).body).toHaveLength(1);
      const res = await B(`/patients/${patientId}/timeline?allHospitals=true`).expect(200);
      expect(res.body.crossHospital).toBe(true);
      expect(res.body.events.some((e: { hospital: { id: string } }) => e.hospital.id === c.hospA.id)).toBe(true);
    });
  });

  // ───────────────────────── Prescriptions ─────────────────────────
  describe('prescriptions', () => {
    let patientId: string;
    let visitId: string;
    let consultationId: string;
    let rxId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
      consultationId = (await startConsult(visitId)).id;
      await post(`/patients/${patientId}/allergies`, c.doc, { allergen: 'Ibuprofen', category: 'DRUG', severity: 'MODERATE' }).expect(201);
    });

    it('rejects an empty item list', async () => {
      await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [] }).expect(400);
    });

    it.each([
      [{ dose: '' }, 'no dose'],
      [{ route: '' }, 'no route'],
      [{ frequency: '' }, 'no frequency'],
      [{ durationDays: 0 }, 'zero days'],
      [{ quantity: -1 }, 'negative quantity'],
      [{ timing: 'MIDNIGHT' }, 'unknown timing'],
    ] as Array<[Record<string, unknown>, string]>)('rejects an item with %j (%s)', async (bad) => {
      await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [med('Paracetamol', bad)] }).expect(400);
    });

    it('another doctor cannot prescribe for this visit', async () => {
      await post(`/consultations/${consultationId}/prescriptions`, c.doc2, { items: [med()] }).expect(403);
    });

    it('a nurse cannot prescribe', async () => {
      await post(`/consultations/${consultationId}/prescriptions`, nurse, { items: [med()] }).expect(403);
    });

    it('creates a draft with a readable number', async () => {
      const res = await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [med('Ibuprofen 400'), med('Pantoprazole', { strength: '40 mg', timing: 'BEFORE_FOOD' })], notes: 'Review in a week' }).expect(201);
      rxId = res.body.id;
      expect(res.body.prescriptionNumber).toMatch(/^LUM-RX-\d{6,}$/);
      expect(res.body).toMatchObject({ status: 'DRAFT', version: 1 });
      expect(res.body.items).toHaveLength(2);
      expect(res.body.items[0].quantity).toBe(15);
    });

    it('only one draft at a time per consultation', async () => {
      const res = await post(`/consultations/${consultationId}/prescriptions`, c.doc, { items: [med()] }).expect(409);
      expect(res.body.error.code).toBe('DRAFT_PRESCRIPTION_OPEN');
    });

    it('blocks finalizing a medicine the patient is allergic to', async () => {
      const res = await post(`/prescriptions/${rxId}/finalize`, c.doc).expect(409);
      expect(res.body.error.code).toBe('ALLERGY_CONFLICT');
      expect(res.body.error.message).toMatch(/Ibuprofen/);
    });

    it('a too-short override reason is rejected', async () => {
      await post(`/prescriptions/${rxId}/finalize`, c.doc, { overrideAllergyReason: 'ok' }).expect(400);
    });

    it('updating the draft replaces the items', async () => {
      const res = await put(`/prescriptions/${rxId}`, c.doc, { items: [med('Paracetamol'), med('Pantoprazole', { strength: '40 mg' }), med('Cetirizine', { strength: '10 mg' })] }).expect(200);
      expect(res.body.items.map((i: { medicineName: string }) => i.medicineName)).toEqual(['Paracetamol', 'Pantoprazole', 'Cetirizine']);
      expect(await ctx.prisma.prescriptionItem.count({ where: { prescriptionId: rxId } })).toBe(3);
    });

    it('another doctor cannot edit it', async () => {
      await put(`/prescriptions/${rxId}`, c.doc2, { items: [med()] }).expect(403);
    });

    it('finalizes and emits prescription.created for the pharmacy', async () => {
      const res = await post(`/prescriptions/${rxId}/finalize`, c.doc).expect(201);
      expect(res.body.status).toBe('FINALIZED');
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'prescription.created', aggregateId: rxId } })).toBe(1);
    });

    it('a finalized prescription cannot be edited, discarded or finalized again', async () => {
      expect((await put(`/prescriptions/${rxId}`, c.doc, { items: [med()] }).expect(409)).body.error.code).toBe('PRESCRIPTION_FINALIZED');
      await ctx.http().delete(`${H()}/prescriptions/${rxId}`).set(c.doc.auth()).expect(409);
      await post(`/prescriptions/${rxId}/finalize`, c.doc).expect(409);
    });

    it('the database refuses to change items of a finalized prescription', async () => {
      await expect(ctx.prisma.prescriptionItem.updateMany({ where: { prescriptionId: rxId }, data: { dose: '2 tablets' } })).rejects.toThrow(/cannot be changed/);
      await expect(
        ctx.prisma.prescriptionItem.create({ data: { prescriptionId: rxId, sortOrder: 99, medicineName: 'X', dose: '1', route: 'Oral', frequency: 'OD' } }),
      ).rejects.toThrow(/cannot be changed/);
    });

    it('the database refuses to change a finalized prescription', async () => {
      await expect(ctx.prisma.prescription.update({ where: { id: rxId }, data: { notes: 'tampered' } })).rejects.toThrow(/revision/);
      await expect(ctx.prisma.prescription.delete({ where: { id: rxId } })).rejects.toThrow(/draft/);
    });

    let revId: string;
    it('revises: a new draft that copies the items and points to the original', async () => {
      const res = await post(`/prescriptions/${rxId}/revise`, c.doc).expect(201);
      revId = res.body.id;
      expect(res.body).toMatchObject({ status: 'DRAFT', version: 2, supersedesId: rxId });
      expect(res.body.items).toHaveLength(3);
      expect(res.body.prescriptionNumber).not.toBe('');
    });

    it('only one revision per prescription', async () => {
      const res = await post(`/prescriptions/${rxId}/revise`, c.doc).expect(409);
      expect(res.body.error.code).toBe('REVISION_EXISTS');
    });

    it('finalizing the revision supersedes the original', async () => {
      await put(`/prescriptions/${revId}`, c.doc, { items: [med('Paracetamol', { durationDays: 3, quantity: 9 })] }).expect(200);
      await post(`/prescriptions/${revId}/finalize`, c.doc).expect(201);
      const orig = await ctx.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } });
      expect(orig.status).toBe('SUPERSEDED');
    });

    it('a superseded prescription cannot be revised or cancelled', async () => {
      await post(`/prescriptions/${rxId}/revise`, c.doc).expect(409);
      await post(`/prescriptions/${rxId}/cancel`, c.doc, { reason: 'Not needed any more' }).expect(409);
    });

    it('cancel needs a reason', async () => {
      await post(`/prescriptions/${revId}/cancel`, c.doc, { reason: 'no' }).expect(400);
    });

    it('cancels a finalized prescription with a reason', async () => {
      const res = await post(`/prescriptions/${revId}/cancel`, c.doc, { reason: 'Patient already has these at home' }).expect(201);
      expect(res.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Patient already has these at home' });
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'prescription.cancelled', aggregateId: revId } })).toBe(1);
    });

    it('overrides an allergy warning with a reason; the override is audited', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const con = await startConsult(w.visitId);
      await post(`/patients/${p.id}/allergies`, c.doc, { allergen: 'Aspirin', category: 'DRUG' }).expect(201);
      const draft = await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med('Aspirin', { strength: '75 mg' })] }).expect(201);
      await post(`/prescriptions/${draft.body.id}/finalize`, c.doc).expect(409);
      await post(`/prescriptions/${draft.body.id}/finalize`, c.doc, { overrideAllergyReason: 'Cardiology advised low dose despite mild GI intolerance' }).expect(201);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'prescription.finalized', entityId: draft.body.id } });
      expect(audit.metadata).toMatchObject({ allergyOverride: true });
    });

    it('food allergies do not block prescriptions', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const con = await startConsult(w.visitId);
      await post(`/patients/${p.id}/allergies`, c.doc, { allergen: 'Peanut', category: 'FOOD' }).expect(201);
      const d = await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med('Peanut oil emollient', { route: 'Topical' })] }).expect(201);
      await post(`/prescriptions/${d.body.id}/finalize`, c.doc).expect(201);
    });

    it('discards a draft', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const con = await startConsult(w.visitId);
      const d = await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med()] }).expect(201);
      await ctx.http().delete(`${H()}/prescriptions/${d.body.id}`).set(c.doc.auth()).expect(200);
      expect(await ctx.prisma.prescription.count({ where: { id: d.body.id } })).toBe(0);
      expect(await ctx.prisma.prescriptionItem.count({ where: { prescriptionId: d.body.id } })).toBe(0);
    });

    it('cannot start a prescription on a finalized consultation', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const con = await startConsult(w.visitId);
      await patch(`/consultations/${con.id}`, c.doc, { chiefComplaint: 'Cough', assessment: 'URTI' }).expect(200);
      await post(`/consultations/${con.id}/finalize`, c.doc).expect(201);
      const res = await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med()] }).expect(409);
      expect(res.body.error.code).toBe('CONSULTATION_FINALIZED');
    });

    it('print view carries hospital, patient, prescriber, allergies and finality', async () => {
      const res = await get(`/prescriptions/${rxId}/print`, c.doc).expect(200);
      expect(res.body.hospital.name).toBeTruthy();
      expect(res.body.patient.globalPatientId).toMatch(/^LUM-P-/);
      expect(res.body.prescriber.fullName).toBe('Dr Meena Krishnan');
      expect(res.body.allergies.map((a: { allergen: string }) => a.allergen)).toContain('Ibuprofen');
      expect(res.body.isFinal).toBe(false); // superseded
    });

    it('print view needs a care relationship', async () => {
      await get(`/prescriptions/${rxId}/print`, c.doc2).expect(403);
    });

    it('lists the prescriptions in the workspace', async () => {
      const res = await get(`/visits/${visitId}/consultation-workspace`, c.doc).expect(200);
      expect(res.body.prescriptions.map((p: { status: string }) => p.status)).toEqual(['SUPERSEDED', 'CANCELLED']);
    });
  });

  // ───────────────────────── Notes ─────────────────────────
  describe('clinical notes', () => {
    let visitId: string;
    let noteId: string;
    beforeAll(async () => {
      const p = await createPatient(ctx.prisma);
      ({ visitId } = await walkIn(p.id));
    });

    it('the doctor writes a note', async () => {
      noteId = (await post(`/visits/${visitId}/notes`, c.doc, { text: 'Patient anxious; reassured.' }).expect(201)).body.id;
    });

    it('a nurse adds an addendum', async () => {
      const res = await post(`/visits/${visitId}/notes`, nurse, { text: 'BP rechecked 140/90', addendumToId: noteId }).expect(201);
      expect(res.body.addendumToId).toBe(noteId);
    });

    it('an addendum must belong to the same visit', async () => {
      const p = await createPatient(ctx.prisma);
      const other = await walkIn(p.id);
      await post(`/visits/${other.visitId}/notes`, c.doc, { text: 'x', addendumToId: noteId }).expect(404);
    });

    it('reception cannot write notes', async () => {
      await post(`/visits/${visitId}/notes`, c.reception, { text: 'x' }).expect(403);
    });

    it('a doctor without care relationship cannot write notes', async () => {
      await post(`/visits/${visitId}/notes`, c.doc2, { text: 'x' }).expect(403);
    });

    it('empty notes are rejected', async () => {
      await post(`/visits/${visitId}/notes`, c.doc, { text: '   ' }).expect(400);
    });

    it('notes are append-only in the database', async () => {
      await expect(ctx.prisma.clinicalNote.update({ where: { id: noteId }, data: { text: 'edited' } })).rejects.toThrow();
      await expect(ctx.prisma.clinicalNote.delete({ where: { id: noteId } })).rejects.toThrow();
    });
  });

  // ───────────────────────── Follow-ups ─────────────────────────
  describe('follow-ups', () => {
    let patientId: string;
    let visitId: string;
    let followUpId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
    });

    it('rejects a date in the past', async () => {
      await post(`/visits/${visitId}/follow-up`, c.doc, { recommendedDate: '2020-01-01' }).expect(400);
    });

    it('only the treating doctor plans a follow-up', async () => {
      await post(`/visits/${visitId}/follow-up`, c.doc2, { recommendedDate: tomorrowLocal() }).expect(403);
    });

    it('plans a follow-up', async () => {
      const res = await post(`/visits/${visitId}/follow-up`, c.doc, { recommendedDate: tomorrowLocal(), notes: 'Review BP' }).expect(201);
      followUpId = res.body.id;
      expect(res.body).toMatchObject({ status: 'PLANNED', recommendedDate: tomorrowLocal(), appointment: null });
    });

    it('one open follow-up per visit', async () => {
      const res = await post(`/visits/${visitId}/follow-up`, c.doc, { recommendedDate: tomorrowLocal() }).expect(409);
      expect(res.body.error.code).toBe('FOLLOW_UP_EXISTS');
    });

    it('reception sees it in the planned list', async () => {
      const res = await get('/follow-ups?status=PLANNED', c.reception).expect(200);
      expect(res.body.map((f: { id: string }) => f.id)).toContain(followUpId);
    });

    let appointmentId: string;
    it('reception books it into a real slot with the same doctor', async () => {
      const slot = (await openSlots(ctx, c, tomorrowLocal()))[5]!;
      const res = await post(`/follow-ups/${followUpId}/book`, c.reception, { startAt: slot }).expect(201);
      appointmentId = res.body.appointment.id;
      expect(res.body.status).toBe('BOOKED');
      expect(res.body.appointment.startAt).toBe(slot);
      const a = await ctx.prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
      expect(a.doctorStaffId).toBe(c.doctor.staffId);
    });

    it('cannot book it twice', async () => {
      const slot = (await openSlots(ctx, c, tomorrowLocal()))[8]!;
      const res = await post(`/follow-ups/${followUpId}/book`, c.reception, { startAt: slot }).expect(409);
      expect(res.body.error.code).toBe('FOLLOW_UP_CLOSED');
    });

    it('moving the appointment keeps the follow-up linked to the new one', async () => {
      const slot = (await openSlots(ctx, c, tomorrowLocal()))[10]!;
      const moved = await post(`/appointments/${appointmentId}/reschedule`, c.reception, { startAt: slot }).expect(201);
      const f = await ctx.prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
      expect(f.appointmentId).toBe(moved.body.id);
      expect(f.status).toBe('BOOKED');
      appointmentId = moved.body.id;
    });

    it('cancelling the appointment returns the follow-up to planned', async () => {
      await post(`/appointments/${appointmentId}/cancel`, c.reception, { reason: 'Patient travelling' }).expect(201);
      const f = await ctx.prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
      expect(f).toMatchObject({ status: 'PLANNED', appointmentId: null });
    });

    it('can be cancelled while planned', async () => {
      const res = await post(`/follow-ups/${followUpId}/cancel`, c.reception).expect(201);
      expect(res.body.status).toBe('CANCELLED');
    });

    it('a booked follow-up is completed when that appointment\'s consultation is finalized', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id, c.doctor2.staffId, c.genmed.id);
      const f = await post(`/visits/${w.visitId}/follow-up`, c.doc2, { recommendedDate: tomorrowLocal() }).expect(201);
      // Book the follow-up for "now" by inserting a same-day check-in flow: use today's walk-in.
      const appt = await ctx.prisma.appointment.create({
        data: {
          appointmentNumber: `LUM-A-FU${Date.now()}`,
          hospitalId: c.hospA.id,
          departmentId: c.genmed.id,
          doctorStaffId: c.doctor2.staffId,
          patientId: p.id,
          startAt: new Date(Date.now() + 60_000),
          endAt: new Date(Date.now() + 16 * 60_000),
          source: 'STAFF',
          status: 'CONFIRMED',
        },
      });
      await ctx.prisma.followUp.update({ where: { id: f.body.id }, data: { status: 'BOOKED', appointmentId: appt.id } });
      const ci = await post(`/appointments/${appt.id}/check-in`, c.reception).expect(201);
      const con = await startConsult(ci.body.visit.id, c.doc2);
      await patch(`/consultations/${con.id}`, c.doc2, { chiefComplaint: 'Review', assessment: 'Better' }).expect(200);
      await post(`/consultations/${con.id}/finalize`, c.doc2).expect(201);
      expect((await ctx.prisma.followUp.findUniqueOrThrow({ where: { id: f.body.id } })).status).toBe('COMPLETED');
    });
  });

  // ───────────────────────── Referrals ─────────────────────────
  describe('referrals', () => {
    let patientId: string;
    let visitId: string;
    let refId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      ({ visitId } = await walkIn(patientId));
    });

    it('needs a target', async () => {
      await post(`/visits/${visitId}/referrals`, c.doc, { reason: 'Needs review' }).expect(400);
    });

    it('cannot refer to yourself', async () => {
      const res = await post(`/visits/${visitId}/referrals`, c.doc, { toDoctorStaffId: c.doctor.staffId, reason: 'Needs review' }).expect(400);
      expect(res.body.error.code).toBe('SELF_REFERRAL');
    });

    it('cannot refer to a doctor of another hospital', async () => {
      const res = await post(`/visits/${visitId}/referrals`, c.doc, { toDoctorStaffId: c.doctorB.staffId, reason: 'Needs review' }).expect(400);
      expect(res.body.error.code).toBe('DOCTOR_NOT_IN_HOSPITAL');
    });

    it('cannot refer to a department of another hospital', async () => {
      await post(`/visits/${visitId}/referrals`, c.doc, { toDepartmentId: c.deptB.id, reason: 'Needs review' }).expect(400);
    });

    it('before the referral, the other doctor has no access', async () => {
      await get(`/patients/${patientId}/timeline`, c.doc2).expect(403);
    });

    it('refers to a colleague', async () => {
      const res = await post(`/visits/${visitId}/referrals`, c.doc, { toDoctorStaffId: c.doctor2.staffId, reason: 'Sugar control review', urgency: 'URGENT' }).expect(201);
      refId = res.body.id;
      expect(res.body).toMatchObject({ status: 'OPEN', urgency: 'URGENT' });
    });

    it('the referral gives the receiving doctor access and shows on their worklist', async () => {
      await get(`/patients/${patientId}/timeline`, c.doc2).expect(200);
      const wl = await get('/doctor/worklist', c.doc2).expect(200);
      expect(wl.body.openReferrals.map((r: { id: string }) => r.id)).toContain(refId);
    });

    it('the referrer cannot accept their own referral', async () => {
      await post(`/referrals/${refId}/respond`, c.doc, { status: 'ACCEPTED' }).expect(403);
    });

    it('the receiver accepts, then completes', async () => {
      expect((await post(`/referrals/${refId}/respond`, c.doc2, { status: 'ACCEPTED', note: 'Will see Friday' }).expect(201)).body.status).toBe('ACCEPTED');
      await post(`/referrals/${refId}/respond`, c.doc2, { status: 'DECLINED' }).expect(409);
      expect((await post(`/referrals/${refId}/respond`, c.doc2, { status: 'COMPLETED' }).expect(201)).body.status).toBe('COMPLETED');
    });

    it('a completed referral no longer grants access by itself', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const r = await post(`/visits/${w.visitId}/referrals`, c.doc, { toDoctorStaffId: c.doctor2.staffId, reason: 'Second opinion' }).expect(201);
      await get(`/patients/${p.id}/timeline`, c.doc2).expect(200);
      await post(`/referrals/${r.body.id}/respond`, c.doc, { status: 'CANCELLED' }).expect(201);
      await get(`/patients/${p.id}/timeline`, c.doc2).expect(403);
    });

    it('a department referral can be taken by any doctor of that department', async () => {
      const p = await createPatient(ctx.prisma);
      const w = await walkIn(p.id);
      const r = await post(`/visits/${w.visitId}/referrals`, c.doc, { toDepartmentId: c.genmed.id, reason: 'General review' }).expect(201);
      const res = await post(`/referrals/${r.body.id}/respond`, c.doc2, { status: 'ACCEPTED' }).expect(201);
      expect(res.body.status).toBe('ACCEPTED');
      expect((await ctx.prisma.referral.findUniqueOrThrow({ where: { id: r.body.id } })).toDoctorStaffId).toBe(c.doctor2.staffId);
    });

    it('external referrals are recorded', async () => {
      const res = await post(`/visits/${visitId}/referrals`, c.doc, { externalFacility: 'State Cancer Institute', reason: 'Oncology opinion' }).expect(201);
      expect(res.body.status).toBe('OPEN');
    });
  });

  // ───────────────────────── Timeline ─────────────────────────
  describe('patient timeline', () => {
    let patientId: string;
    beforeAll(async () => {
      patientId = (await createPatient(ctx.prisma)).id;
      const { visitId } = await walkIn(patientId);
      await post(`/patients/${patientId}/vitals`, nurse, { visitId, pulseBpm: 80, systolicMmHg: 130, diastolicMmHg: 85 }).expect(201);
      const con = await startConsult(visitId);
      await patch(`/consultations/${con.id}`, c.doc, { chiefComplaint: 'Cough' }).expect(200);
      await post(`/consultations/${con.id}/diagnoses`, c.doc, { description: 'Acute bronchitis', icdCode: 'J20.9' }).expect(201);
      const rx = await post(`/consultations/${con.id}/prescriptions`, c.doc, { items: [med()] }).expect(201);
      await post(`/prescriptions/${rx.body.id}/finalize`, c.doc).expect(201);
      await post(`/visits/${visitId}/notes`, c.doc, { text: 'Smoker; advised cessation' }).expect(201);
      await post(`/consultations/${con.id}/finalize`, c.doc).expect(201);
    });

    it('returns real events, newest first, each linked to its record', async () => {
      const res = await get(`/patients/${patientId}/timeline`, c.doc).expect(200);
      const kinds = new Set(res.body.events.map((e: { kind: string }) => e.kind));
      for (const k of ['appointment', 'visit', 'consultation', 'diagnosis', 'vital', 'prescription', 'note']) expect(kinds.has(k)).toBe(true);
      const times = res.body.events.map((e: { at: string }) => e.at);
      expect([...times].sort().reverse()).toEqual(times);
      for (const e of res.body.events) expect(e.ref.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('includes the appointment journey from status history', async () => {
      const res = await get(`/patients/${patientId}/timeline?kinds=appointment`, c.doc).expect(200);
      const titles = res.body.events.map((e: { title: string }) => e.title);
      expect(titles).toEqual(expect.arrayContaining(['Appointment booked', 'Arrived and checked in', 'Consultation started', 'Appointment completed']));
    });

    it('filters by kind', async () => {
      const res = await get(`/patients/${patientId}/timeline?kinds=vital,diagnosis`, c.doc).expect(200);
      expect(new Set(res.body.events.map((e: { kind: string }) => e.kind))).toEqual(new Set(['vital', 'diagnosis']));
    });

    it('rejects unknown kinds', async () => {
      await get(`/patients/${patientId}/timeline?kinds=gossip`, c.doc).expect(400);
    });

    it('filters by date range', async () => {
      const res = await get(`/patients/${patientId}/timeline?to=2020-01-01`, c.doc).expect(200);
      expect(res.body.events).toHaveLength(0);
    });

    it('limits the number of events', async () => {
      const res = await get(`/patients/${patientId}/timeline?limit=2`, c.doc).expect(200);
      expect(res.body.events).toHaveLength(2);
    });

    it('a patient with no history has an empty timeline, not invented events', async () => {
      const p = await createPatient(ctx.prisma);
      const slot = (await openSlots(ctx, c))[20]!;
      await post('/appointments', c.reception, { patientId: p.id, doctorStaffId: c.doctor.staffId, startAt: slot, source: 'PHONE' }).expect(201);
      const res = await get(`/patients/${p.id}/timeline`, c.doc).expect(200);
      expect(res.body.events.map((e: { event: string }) => e.event)).toEqual(['appointment.confirmed']);
    });
  });

  // ───────────────────────── Patient portal ─────────────────────────
  describe('patient portal', () => {
    let pt: Awaited<ReturnType<typeof portalPatient>>;
    let releasedVisit: string;
    let withheldVisit: string;
    beforeAll(async () => {
      pt = await portalPatient(ctx);
      // Visit 1: released consultation with a finalized prescription.
      const w1 = await walkIn(pt.patientId);
      releasedVisit = w1.visitId;
      const c1 = await startConsult(w1.visitId);
      await patch(`/consultations/${c1.id}`, c.doc, { chiefComplaint: 'Headache', assessment: 'Tension headache', plan: 'Rest, fluids', followUpInstructions: 'Return if worse' }).expect(200);
      await post(`/consultations/${c1.id}/diagnoses`, c.doc, { description: 'Tension-type headache', icdCode: 'G44.2', isPrimary: true }).expect(201);
      const rx = await post(`/consultations/${c1.id}/prescriptions`, c.doc, { items: [med()] }).expect(201);
      await post(`/prescriptions/${rx.body.id}/finalize`, c.doc).expect(201);
      await post(`/visits/${w1.visitId}/notes`, c.doc, { text: 'Internal: discuss stress' }).expect(201);
      await post(`/consultations/${c1.id}/finalize`, c.doc, { releasedToPatient: true }).expect(201);
      // Visit 2 (another doctor, so not a same-day duplicate): withheld summary.
      const w2 = await walkIn(pt.patientId, c.doctor2.staffId, c.genmed.id);
      withheldVisit = w2.visitId;
      const c2 = await startConsult(w2.visitId, c.doc2);
      await patch(`/consultations/${c2.id}`, c.doc2, { chiefComplaint: 'Sensitive', assessment: 'Withheld assessment' }).expect(200);
      await post(`/consultations/${c2.id}/prescriptions`, c.doc2, { items: [med('Draft only')] }).expect(201);
    });
    const me = (p: string) => ctx.http().get(`${API}/patients/me${p}`).set(pt.auth());

    it('shows the released consultation summary with diagnoses', async () => {
      const res = await me('/visits').expect(200);
      const v = res.body.find((x: { id: string }) => x.id === releasedVisit);
      expect(v.consultation).toMatchObject({ chiefComplaint: 'Headache', assessment: 'Tension headache', followUpInstructions: 'Return if worse' });
      expect(v.consultation.diagnoses[0]).toMatchObject({ icdCode: 'G44.2' });
      expect(v.summaryPending).toBe(false);
    });

    it('hides a draft consultation', async () => {
      const res = await me('/visits').expect(200);
      const v = res.body.find((x: { id: string }) => x.id === withheldVisit);
      expect(v.consultation).toBeNull();
      expect(v.summaryPending).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('Withheld assessment');
    });

    it('hides a finalized consultation the doctor withheld', async () => {
      const c2 = await ctx.prisma.consultation.findUniqueOrThrow({ where: { visitId: withheldVisit } });
      const draft = await ctx.prisma.prescription.findFirstOrThrow({ where: { consultationId: c2.id, status: 'DRAFT' } });
      await ctx.http().delete(`${H()}/prescriptions/${draft.id}`).set(c.doc2.auth()).expect(200);
      await post(`/consultations/${c2.id}/finalize`, c.doc2, { releasedToPatient: false }).expect(201);
      const res = await me('/visits').expect(200);
      expect(res.body.find((x: { id: string }) => x.id === withheldVisit).consultation).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain('Withheld assessment');
    });

    it('lists only finalized prescriptions', async () => {
      const res = await me('/prescriptions').expect(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].status).toBe('FINALIZED');
      expect(res.body[0].hospital.id).toBe(c.hospA.id);
    });

    it('opens a single prescription with patient and hospital details', async () => {
      const list = await me('/prescriptions').expect(200);
      const res = await me(`/prescriptions/${list.body[0].id}`).expect(200);
      expect(res.body).toMatchObject({ isFinal: true });
      expect(res.body.patient.globalPatientId).toMatch(/^LUM-P-/);
    });

    it('cannot open someone else\'s prescription', async () => {
      const other = await ctx.prisma.prescription.findFirstOrThrow({ where: { patientId: { not: pt.patientId }, status: 'FINALIZED' } });
      await me(`/prescriptions/${other.id}`).expect(404);
    });

    it('the patient timeline never contains clinical notes or drafts', async () => {
      const res = await me('/timeline').expect(200);
      const kinds = new Set(res.body.events.map((e: { kind: string }) => e.kind));
      expect(kinds.has('note')).toBe(false);
      expect(kinds.has('consultation')).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('Internal: discuss stress');
      expect(res.body.events.filter((e: { event: string }) => e.event === 'prescription.drafted')).toHaveLength(0);
    });

    it('shows the health summary', async () => {
      await post(`/patients/${pt.patientId}/allergies`, c.doc, { allergen: 'Shellfish', category: 'FOOD' }).expect(201);
      const res = await me('/health-summary').expect(200);
      expect(res.body.allergies.map((a: { allergen: string }) => a.allergen)).toContain('Shellfish');
    });

    it('staff tokens cannot use the patient endpoints', async () => {
      await ctx.http().get(`${API}/patients/me/visits`).set(c.doc.auth()).expect(403);
    });

    it('patients cannot use staff clinical endpoints', async () => {
      await ctx.http().get(`${H()}/patients/${pt.patientId}/timeline`).set(pt.auth()).expect(403);
    });

    it('needs a sign-in', async () => {
      await ctx.http().get(`${API}/patients/me/visits`).expect(401);
    });
  });
});
