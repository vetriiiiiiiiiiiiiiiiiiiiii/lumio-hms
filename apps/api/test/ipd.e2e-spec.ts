import { localDate, zonedToUtc } from '../src/scheduling/time';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, portalPatient, setupClinic, todayLocal, TZ, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 6: wards, beds, admissions, nursing chart, medication administration, discharge, bed billing. */
describe('IPD and nursing (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let nurse: Actor;
  let nurse2: Actor;
  let nurseB: Actor;
  let billing: Actor;
  let pharmacist: Actor;
  let wardId: string;
  let icuId: string;
  const beds: Record<string, string> = {};
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const get = (p: string, a: Actor, hid?: string) => ctx.http().get(`${H(hid)}${p}`).set(a.auth());
  const post = (p: string, a: Actor, body: unknown = {}, hid?: string) => ctx.http().post(`${H(hid)}${p}`).set(a.auth()).send(body as object);
  const put = (p: string, a: Actor, body: unknown) => ctx.http().put(`${H()}${p}`).set(a.auth()).send(body as object);
  const patch = (p: string, a: Actor, body: unknown) => ctx.http().patch(`${H()}${p}`).set(a.auth()).send(body as object);
  const del = (p: string, a: Actor) => ctx.http().delete(`${H()}${p}`).set(a.auth());
  const role = async (roles: string[], hospitalId = c.hospA.id) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles }] }));
  const summary = { finalDiagnosis: 'Community-acquired pneumonia', courseInHospital: 'IV antibiotics for 3 days, then oral; fever settled.', conditionAtDischarge: 'Stable, afebrile', dischargeMedications: 'Amoxicillin 500 mg three times a day for 5 days', followUpInstructions: 'Review in OPD after one week' };
  /** A dose time about an hour from now, so it is after the order starts and may be recorded now. */
  const soon = () => {
    const at = new Date(Date.now() + 60 * 60_000);
    const day = localDate(at, TZ);
    const [hh, mm] = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at).split(':');
    const time = `${hh}:${mm}`;
    return { day, time, iso: zonedToUtc(day, Number(hh) * 60 + Number(mm), TZ).toISOString() };
  };
  const request = async (patientId: string, a: Actor = c.doc, extra: Record<string, unknown> = {}) => {
    const res = await post('/admissions', a, { patientId, reason: 'Fever and breathlessness for three days', ...extra });
    if (res.status !== 201) throw new Error(`request ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; admissionNumber: string };
  };
  const admitted = async (bed: string, patientId?: string) => {
    const pid = patientId ?? (await createPatient(ctx.prisma)).id;
    const a = await request(pid);
    const res = await post(`/admissions/${a.id}/admit`, c.reception, { bedId: beds[bed] });
    if (res.status !== 201) throw new Error(`admit ${res.status} ${JSON.stringify(res.body)}`);
    return { ...res.body, patientId: pid } as { id: string; visit: { id: string }; patientId: string };
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    nurse = await role(['NURSE']);
    nurse2 = await role(['NURSE']);
    nurseB = await role(['NURSE'], c.hospB.id);
    billing = await role(['BILLING_STAFF']);
    pharmacist = await role(['PHARMACIST']);
  });
  afterAll(() => ctx.close());

  // ───────────────────────── Wards and beds ─────────────────────────
  describe('wards and beds', () => {
    it('lets the hospital admin create wards with a daily rate', async () => {
      wardId = (await post('/wards', c.admin, { code: 'GW1', name: 'General Ward 1', type: 'GENERAL', floor: '2', dailyRate: 1500 }).expect(201)).body.id;
      icuId = (await post('/wards', c.admin, { code: 'ICU', name: 'Intensive Care', type: 'ICU', dailyRate: 6000 }).expect(201)).body.id;
    });

    it.each([
      ['a duplicate code', { code: 'GW1', name: 'Dup', dailyRate: 1 }, 409],
      ['a negative rate', { code: 'X1', name: 'Bad', dailyRate: -1 }, 400],
      ['an unknown type', { code: 'X2', name: 'Bad', type: 'SUITE', dailyRate: 1 }, 400],
      ['a one-letter name', { code: 'X3', name: 'B', dailyRate: 1 }, 400],
    ])('rejects %s', async (_l, body, status) => {
      await post('/wards', c.admin, body).expect(status);
    });

    it('keeps ward setup to bed managers', async () => {
      await post('/wards', c.reception, { code: 'X9', name: 'Nope', dailyRate: 1 }).expect(403);
      await post('/wards', nurse, { code: 'X9', name: 'Nope', dailyRate: 1 }).expect(403);
    });

    it('adds beds and refuses duplicates', async () => {
      const res = await post(`/wards/${wardId}/beds`, c.admin, { codes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] }).expect(201);
      for (const b of res.body) beds[b.code] = b.id;
      const icu = await post(`/wards/${icuId}/beds`, c.admin, { codes: ['ICU1', 'ICU2'] }).expect(201);
      for (const b of icu.body) beds[b.code] = b.id;
      expect((await post(`/wards/${wardId}/beds`, c.admin, { codes: ['A1'] }).expect(409)).body.error.code).toBe('CODE_TAKEN');
      await post(`/wards/${wardId}/beds`, c.admin, { codes: ['B1', 'B1'] }).expect(400);
    });

    it('changes a ward’s rate, and needs at least one change', async () => {
      expect((await patch(`/wards/${icuId}`, c.admin, { dailyRate: 6500 }).expect(200)).body.dailyRate).toBe(6500);
      await patch(`/wards/${icuId}`, c.admin, {}).expect(400);
      await patch(`/wards/${icuId}`, c.reception, { dailyRate: 1 }).expect(403);
      await patch(`/wards/${icuId}`, c.admin, { dailyRate: 6000 }).expect(200);
    });

    it('shows bed counts per ward', async () => {
      const res = await get('/wards', c.reception).expect(200);
      expect(res.body.find((w: { id: string }) => w.id === wardId)).toMatchObject({ beds: 6, available: 6, occupied: 0, dailyRate: 1500 });
    });

    it('takes a bed out of service for maintenance', async () => {
      await put(`/beds/${beds.A6}/status`, c.admin, { status: 'MAINTENANCE' }).expect(200);
      expect((await put(`/beds/${beds.A5}/status`, nurse, { status: 'MAINTENANCE' }).expect(403)).body.error.code).toBe('BED_MANAGE_REQUIRED');
      await put(`/beds/${beds.A5}/status`, c.reception, { status: 'OCCUPIED' }).expect(400);
    });

    it('shows the bed board', async () => {
      const res = await get(`/beds?wardId=${wardId}`, c.reception).expect(200);
      expect(res.body.map((b: { code: string; status: string }) => `${b.code}:${b.status}`)).toEqual(['A1:AVAILABLE', 'A2:AVAILABLE', 'A3:AVAILABLE', 'A4:AVAILABLE', 'A5:AVAILABLE', 'A6:MAINTENANCE']);
    });

    it('hides another hospital’s wards', async () => {
      expect((await get('/wards', c.receptionB, c.hospB.id).expect(200)).body).toEqual([]);
      await get('/wards', c.receptionB).expect(403);
    });
  });

  // ───────────────────────── Admission requests ─────────────────────────
  describe('admission requests', () => {
    it('lets the doctor request an admission as the attending doctor', async () => {
      const p = await createPatient(ctx.prisma);
      const res = await post('/admissions', c.doc, { patientId: p.id, reason: 'Chest pain under evaluation', provisionalDiagnosis: 'Unstable angina' }).expect(201);
      expect(res.body).toMatchObject({ status: 'REQUESTED', attendingDoctor: { staffId: c.doctor.staffId }, department: { id: c.cardio.id }, bed: null, visit: null });
      expect(res.body.admissionNumber).toMatch(/^LUM-ADM-\d{6}$/);
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'admission.requested', aggregateId: res.body.id } })).toBe(1);
    });

    it('lets the admission desk request one for a named doctor', async () => {
      const p = await createPatient(ctx.prisma);
      await post('/admissions', c.reception, { patientId: p.id, attendingDoctorStaffId: c.doctor2.staffId, reason: 'Dehydration' }).expect(201);
    });

    it('needs an attending doctor when the requester is not one', async () => {
      const p = await createPatient(ctx.prisma);
      expect((await post('/admissions', c.reception, { patientId: p.id, reason: 'Dehydration' }).expect(400)).body.error.code).toBe('ATTENDING_DOCTOR_REQUIRED');
      expect((await post('/admissions', c.reception, { patientId: p.id, attendingDoctorStaffId: c.doctorB.staffId, reason: 'Dehydration' }).expect(400)).body.error.code).toBe('ATTENDING_DOCTOR_REQUIRED');
    });

    it('allows only one open admission per patient', async () => {
      const p = await createPatient(ctx.prisma);
      await request(p.id);
      expect((await post('/admissions', c.doc, { patientId: p.id, reason: 'Again' }).expect(409)).body.error.code).toBe('ALREADY_ADMITTED');
    });

    it('refuses merged records, a foreign visit and a missing reason', async () => {
      const merged = await createPatient(ctx.prisma);
      const survivor = await createPatient(ctx.prisma);
      await ctx.prisma.patient.update({ where: { id: merged.id }, data: { status: 'MERGED', mergedIntoId: survivor.id } });
      expect((await post('/admissions', c.doc, { patientId: merged.id, reason: 'Fever' }).expect(409)).body.error.code).toBe('PATIENT_MERGED');
      const p = await createPatient(ctx.prisma);
      const other = await createPatient(ctx.prisma);
      const v = await post('/appointments', c.reception, { patientId: other.id, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201);
      expect((await post('/admissions', c.doc, { patientId: p.id, reason: 'Fever', sourceVisitId: v.body.visit.id }).expect(400)).body.error.code).toBe('VISIT_PATIENT_MISMATCH');
      await post('/admissions', c.doc, { patientId: p.id, reason: '' }).expect(400);
    });

    it('keeps requests to admission staff and doctors', async () => {
      const p = await createPatient(ctx.prisma);
      await post('/admissions', nurse, { patientId: p.id, reason: 'Fever' }).expect(403);
      await post('/admissions', billing, { patientId: p.id, reason: 'Fever' }).expect(403);
    });

    it('cancels a request with a reason, but not twice', async () => {
      const a = await request((await createPatient(ctx.prisma)).id);
      await post(`/admissions/${a.id}/cancel`, c.reception, { reason: 'no' }).expect(400);
      expect((await post(`/admissions/${a.id}/cancel`, c.reception, { reason: 'Patient chose another hospital' }).expect(201)).body.status).toBe('CANCELLED');
      await post(`/admissions/${a.id}/cancel`, c.reception, { reason: 'Patient chose another hospital' }).expect(409);
    });
  });

  // ───────────────────────── Admitting ─────────────────────────
  describe('admitting and beds', () => {
    let adm: { id: string; visit: { id: string; visitNumber: string }; patientId: string };

    it('admits to a free bed, opening an inpatient visit and copying the ward rate', async () => {
      const p = await createPatient(ctx.prisma);
      const r = await request(p.id);
      const res = await post(`/admissions/${r.id}/admit`, c.reception, { bedId: beds.A1 }).expect(201);
      adm = { ...res.body, patientId: p.id };
      expect(res.body).toMatchObject({ status: 'ADMITTED', bed: { code: 'A1', dailyRate: 1500, ward: { id: wardId } } });
      expect(res.body.visit.visitNumber).toMatch(/^LUM-V-\d{6}$/);
      const v = await ctx.prisma.visit.findUniqueOrThrow({ where: { id: res.body.visit.id } });
      expect(v).toMatchObject({ type: 'IPD', tokenNumber: 0, doctorStaffId: c.doctor.staffId, status: 'OPEN' });
      expect((await ctx.prisma.bed.findUniqueOrThrow({ where: { id: beds.A1 } })).status).toBe('OCCUPIED');
      expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: { in: ['admission.created', 'bed.allocated'] }, payload: { path: ['admissionId'], equals: r.id } } })).toBe(2);
    });

    it('keeps inpatient visits out of the OPD queue and token numbering', async () => {
      const q = (await get(`/queue?date=${todayLocal()}`, c.reception).expect(200)).body;
      const ids = JSON.stringify(q);
      expect(ids).not.toContain(adm.visit.id);
      const p = await createPatient(ctx.prisma);
      const v = await post('/appointments', c.reception, { patientId: p.id, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201);
      expect(v.body.visit.tokenNumber).toBeGreaterThan(0);
    });

    it.each([
      ['an occupied bed', 'A1'],
      ['a bed under maintenance', 'A6'],
    ])('refuses %s', async (_l, bed) => {
      const r = await request((await createPatient(ctx.prisma)).id);
      expect((await post(`/admissions/${r.id}/admit`, c.reception, { bedId: beds[bed] }).expect(409)).body.error.code).toBe('BED_NOT_AVAILABLE');
      await post(`/admissions/${r.id}/cancel`, c.reception, { reason: 'Test clean-up' }).expect(201);
    });

    it('cannot admit twice or cancel after admission', async () => {
      await post(`/admissions/${adm.id}/admit`, c.reception, { bedId: beds.A2 }).expect(409);
      await post(`/admissions/${adm.id}/cancel`, c.reception, { reason: 'Changed our mind' }).expect(409);
    });

    it('gives a free bed to exactly one of two patients admitted at the same moment', async () => {
      const r1 = await request((await createPatient(ctx.prisma)).id);
      const r2 = await request((await createPatient(ctx.prisma)).id);
      const [a, b] = await Promise.all([post(`/admissions/${r1.id}/admit`, c.reception, { bedId: beds.A2 }), post(`/admissions/${r2.id}/admit`, c.reception, { bedId: beds.A2 })]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      expect(await ctx.prisma.bedAllocation.count({ where: { bedId: beds.A2, endAt: null } })).toBe(1);
      const loser = a.status === 409 ? r1 : r2;
      await post(`/admissions/${loser.id}/cancel`, c.reception, { reason: 'Test clean-up' }).expect(201);
    });

    it('enforces one open stay per bed and no overlapping stays in the database', async () => {
      const al = await ctx.prisma.bedAllocation.findFirstOrThrow({ where: { admissionId: adm.id } });
      const other = await request((await createPatient(ctx.prisma)).id);
      await expect(ctx.prisma.bedAllocation.create({ data: { hospitalId: c.hospA.id, admissionId: other.id, bedId: beds.A1!, dailyRate: 1, allocatedById: c.doctor.staffId } })).rejects.toThrow(/bed_allocations_bed_open_uq|Unique constraint/);
      await expect(ctx.prisma.bedAllocation.create({ data: { hospitalId: c.hospA.id, admissionId: other.id, bedId: beds.A1!, startAt: new Date(al.startAt.getTime() - 3_600_000), endAt: new Date(al.startAt.getTime() + 60_000), dailyRate: 1, allocatedById: c.doctor.staffId } })).rejects.toThrow(/bed_allocations_no_overlap/);
      await expect(ctx.prisma.bedAllocation.update({ where: { id: al.id }, data: { dailyRate: 1 } })).rejects.toThrow(/Only the end/);
      await expect(ctx.prisma.admission.delete({ where: { id: adm.id } })).rejects.toThrow(/never deleted/);
      await post(`/admissions/${other.id}/cancel`, c.reception, { reason: 'Test clean-up' }).expect(201);
    });

    it('rejects an admission in an impossible state', async () => {
      await expect(ctx.prisma.admission.update({ where: { id: adm.id }, data: { status: 'DISCHARGED' } })).rejects.toThrow(/admissions_state_chk/);
    });

    it('moves the patient to another bed and sends the old one for cleaning', async () => {
      expect((await post(`/admissions/${adm.id}/transfer`, c.reception, { bedId: beds.A1, reason: 'Same bed' }).expect(400)).body.error.code).toBe('SAME_BED');
      await post(`/admissions/${adm.id}/transfer`, c.reception, { bedId: beds.ICU1 }).expect(400);
      const res = await post(`/admissions/${adm.id}/transfer`, c.reception, { bedId: beds.ICU1, reason: 'Needs closer monitoring' }).expect(201);
      expect(res.body.bed).toMatchObject({ code: 'ICU1', dailyRate: 6000 });
      expect(res.body.bedHistory.map((h: { bed: string; endAt: string | null }) => [h.bed, h.endAt === null])).toEqual([['A1', false], ['ICU1', true]]);
      expect((await ctx.prisma.bed.findUniqueOrThrow({ where: { id: beds.A1 } })).status).toBe('CLEANING');
    });

    it('lets ward staff mark a cleaned bed available, but never an occupied one', async () => {
      await put(`/beds/${beds.A1}/status`, nurse, { status: 'AVAILABLE' }).expect(200);
      expect((await put(`/beds/${beds.ICU1}/status`, c.admin, { status: 'AVAILABLE' }).expect(409)).body.error.code).toBe('BED_OCCUPIED');
      await put(`/beds/${beds.A1}/status`, billing, { status: 'CLEANING' }).expect(403);
    });

    it('shows the occupant on the bed board and in the current list', async () => {
      const board = (await get(`/beds?wardId=${icuId}`, c.reception).expect(200)).body;
      expect(board[0]).toMatchObject({ code: 'ICU1', status: 'OCCUPIED', occupant: { admissionId: adm.id } });
      const list = (await get(`/admissions?status=ADMITTED&wardId=${icuId}`, c.reception).expect(200)).body;
      expect(list.map((x: { id: string }) => x.id)).toEqual([adm.id]);
    });

    it('lists the attending doctor’s patients under “mine”', async () => {
      const mine = (await get('/admissions?mine=true', c.doc).expect(200)).body.map((x: { id: string }) => x.id);
      expect(mine).toContain(adm.id);
      expect((await get('/admissions?mine=true', c.doc2).expect(200)).body.map((x: { id: string }) => x.id)).not.toContain(adm.id);
    });

    it('keeps admissions within the hospital', async () => {
      await get(`/admissions/${adm.id}`, c.receptionB, c.hospB.id).expect(404);
      await get(`/admissions/${adm.id}`, c.receptionB).expect(403);
      await get('/admissions', billing).expect(403);
    });

    // ───────────── Nursing ─────────────
    describe('nursing', () => {
      it('keeps the chart from staff who are not caring for the patient', async () => {
        expect((await get(`/admissions/${adm.id}/chart`, nurse).expect(403)).body.error.code).toBe('CARE_RELATIONSHIP_REQUIRED');
        expect((await post(`/admissions/${adm.id}/observations`, nurse, { pulse: 80 }).expect(403)).body.error.code).toBe('NOT_ASSIGNED');
        await get(`/admissions/${adm.id}/chart`, c.reception).expect(403);
      });

      it('lets a nurse take the patient and lists nurses for the in-charge', async () => {
        const res = await post(`/admissions/${adm.id}/nurses`, nurse, {}).expect(201);
        expect(res.body.nurseStaffId).toBeTruthy();
        expect((await post(`/admissions/${adm.id}/nurses`, nurse, {}).expect(409)).body.error.code).toBe('ALREADY_ASSIGNED');
        const list = (await get('/nurses', nurse).expect(200)).body.map((n: { staffId: string }) => n.staffId);
        expect(list.length).toBeGreaterThanOrEqual(2);
        expect((await post(`/admissions/${adm.id}/nurses`, nurse, { nurseStaffId: c.doctor.staffId }).expect(400)).body.error.code).toBe('NOT_A_NURSE');
      });

      it.each([
        ['no values', {}],
        ['half a blood pressure', { systolic: 120 }],
        ['an impossible SpO2', { spo2: 120 }],
        ['a temperature with two decimals', { temperatureC: 37.25 }],
        ['an unknown consciousness level', { consciousness: 'SLEEPY' }],
      ])('rejects an observation with %s', async (_l, body) => {
        await post(`/admissions/${adm.id}/observations`, nurse, body).expect(400);
      });

      it('refuses observations timed in the future or before admission', async () => {
        expect((await post(`/admissions/${adm.id}/observations`, nurse, { pulse: 80, recordedAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(400)).body.error.code).toBe('TIME_IN_FUTURE');
        expect((await post(`/admissions/${adm.id}/observations`, nurse, { pulse: 80, recordedAt: new Date(Date.now() - 86_400_000).toISOString() }).expect(400)).body.error.code).toBe('BEFORE_ADMISSION');
      });

      it('records observations and keeps them append-only', async () => {
        await post(`/admissions/${adm.id}/observations`, nurse, { temperatureC: 38.4, pulse: 104, respiratoryRate: 22, systolic: 118, diastolic: 76, spo2: 93, painScore: 3, consciousness: 'ALERT', intakeMl: 500, outputMl: 300 }).expect(201);
        await post(`/admissions/${adm.id}/observations`, nurse, { note: 'Comfortable, sleeping' }).expect(201);
        const o = await ctx.prisma.nursingObservation.findFirstOrThrow({ where: { admissionId: adm.id } });
        await expect(ctx.prisma.nursingObservation.update({ where: { id: o.id }, data: { pulse: 70 } })).rejects.toThrow(/append-only/);
        await expect(ctx.prisma.nursingObservation.delete({ where: { id: o.id } })).rejects.toThrow(/append-only/);
      });

      it('records nursing notes and shift handovers', async () => {
        await post(`/admissions/${adm.id}/notes`, nurse, { text: 'Tolerating oral fluids.' }).expect(201);
        await post(`/admissions/${adm.id}/notes`, nurse, { kind: 'HANDOVER', text: 'Night shift: IV line patent, next dose at 22:00.' }).expect(201);
        await post(`/admissions/${adm.id}/notes`, c.doc, { text: 'Ward round: improving.' }).expect(201);
        await post(`/admissions/${adm.id}/notes`, nurse, { text: 'ok' }).expect(400);
        await post(`/admissions/${adm.id}/notes`, nurse2, { text: 'Not my patient' }).expect(403);
      });

      it('shows the chart to the assigned nurse and the attending doctor, audited', async () => {
        const res = await get(`/admissions/${adm.id}/chart`, nurse).expect(200);
        expect(res.body.observations).toHaveLength(2);
        expect(res.body.observations[1]).toMatchObject({ temperatureC: 38.4, spo2: 93 });
        expect(res.body.notes.map((n: { kind: string }) => n.kind).sort()).toEqual(['HANDOVER', 'NOTE', 'NOTE']);
        await get(`/admissions/${adm.id}/chart`, c.doc).expect(200);
        expect(await ctx.prisma.auditLog.count({ where: { action: 'clinical.read', entityId: adm.patientId } })).toBeGreaterThanOrEqual(2);
      });

      it('allows audited emergency access to the chart', async () => {
        const res = await get(`/admissions/${adm.id}/chart?breakGlassReason=${encodeURIComponent('Covering nurse during a code blue')}`, nurse2).expect(200);
        expect(res.body.access).toBe('break_glass');
        expect(await ctx.prisma.auditLog.count({ where: { action: 'clinical.break_glass', entityId: adm.patientId } })).toBe(1);
      });

      it('ends an assignment', async () => {
        const n2 = await post(`/admissions/${adm.id}/nurses`, nurse, { nurseStaffId: (await ctx.prisma.staff.findFirstOrThrow({ where: { userId: nurse2.user.id } })).id }).expect(201);
        await post(`/admissions/${adm.id}/observations`, nurse2, { pulse: 90 }).expect(201);
        await del(`/admissions/${adm.id}/nurses/${n2.body.assignmentId}`, nurse).expect(200);
        await post(`/admissions/${adm.id}/observations`, nurse2, { pulse: 90 }).expect(403);
        await del(`/admissions/${adm.id}/nurses/${n2.body.assignmentId}`, nurse).expect(404);
      });
    });

    // ───────────── Medication chart ─────────────
    describe('medication chart', () => {
      let orderId: string;
      let prnId: string;
      let dose: ReturnType<typeof soon>;

      it('lets the attending doctor chart a scheduled medicine', async () => {
        dose = soon();
        const res = await post(`/admissions/${adm.id}/medication-orders`, c.doc, { medicineName: 'Ceftriaxone', strength: '1 g', dose: '1 g', route: 'IV', frequency: 'Once daily', scheduleTimes: [dose.time] }).expect(201);
        orderId = res.body.id;
        prnId = (await post(`/admissions/${adm.id}/medication-orders`, c.doc, { medicineName: 'Paracetamol', strength: '500 mg', dose: '1 tablet', route: 'Oral', frequency: 'When needed for fever', asNeeded: true, instructions: 'Not more than 4 doses a day' }).expect(201)).body.id;
      });

      it.each([
        ['no times and not as-needed', { scheduleTimes: [] }],
        ['an invalid time', { scheduleTimes: ['25:00'] }],
        ['a repeated time', { scheduleTimes: ['08:00', '08:00'] }],
      ])('rejects an order with %s', async (_l, extra) => {
        await post(`/admissions/${adm.id}/medication-orders`, c.doc, { medicineName: 'Ceftriaxone', dose: '1 g', route: 'IV', frequency: 'Daily', ...extra }).expect(400);
      });

      it('keeps ordering to the doctors caring for the patient', async () => {
        await post(`/admissions/${adm.id}/medication-orders`, nurse, { medicineName: 'X', dose: '1', route: 'Oral', frequency: 'Daily', scheduleTimes: ['08:00'] }).expect(403);
        expect((await post(`/admissions/${adm.id}/medication-orders`, c.doc2, { medicineName: 'Xylo', dose: '1', route: 'Oral', frequency: 'Daily', scheduleTimes: ['08:00'] }).expect(403)).body.error.code).toBe('NOT_ASSIGNED');
      });

      it('shows the dose as due on the day’s chart', async () => {
        const res = await get(`/admissions/${adm.id}/mar?date=${dose.day}`, nurse).expect(200);
        const o = res.body.orders.find((x: { orderId: string }) => x.orderId === orderId);
        expect(o.doses).toEqual([expect.objectContaining({ scheduledFor: dose.iso, status: 'DUE' })]);
      });

      it.each([
        ['a time that is not on the schedule', () => ({ scheduledFor: new Date(new Date(dose.iso).getTime() + 60_000).toISOString(), status: 'ADMINISTERED' }), 400, 'NOT_A_SCHEDULED_DOSE'],
        ['no dose time for a scheduled order', () => ({ status: 'ADMINISTERED' }), 400, 'DOSE_REQUIRED'],
        ['withholding without a reason', () => ({ scheduledFor: dose.iso, status: 'WITHHELD' }), 400, null],
        ['a give time in the future', () => ({ scheduledFor: dose.iso, status: 'ADMINISTERED', administeredAt: new Date(Date.now() + 3_600_000).toISOString() }), 400, 'TIME_IN_FUTURE'],
      ])('refuses %s', async (_l, body, status, code) => {
        const res = await post(`/admissions/${adm.id}/administrations`, nurse, { orderId, ...body() }).expect(status);
        if (code) expect(res.body.error.code).toBe(code);
      });

      it('keeps administration to the assigned nurse', async () => {
        await post(`/admissions/${adm.id}/administrations`, c.doc, { orderId, scheduledFor: dose.iso, status: 'ADMINISTERED' }).expect(403);
        await post(`/admissions/${adm.id}/administrations`, nurse2, { orderId, scheduledFor: dose.iso, status: 'ADMINISTERED' }).expect(403);
      });

      it('records the dose once, append-only', async () => {
        const res = await post(`/admissions/${adm.id}/administrations`, nurse, { orderId, scheduledFor: dose.iso, status: 'ADMINISTERED' }).expect(201);
        expect(res.body).toMatchObject({ status: 'ADMINISTERED', scheduledFor: dose.iso });
        expect((await post(`/admissions/${adm.id}/administrations`, nurse, { orderId, scheduledFor: dose.iso, status: 'WITHHELD', reason: 'Patient refused' }).expect(409)).body.error.code).toBe('DOSE_ALREADY_RECORDED');
        await expect(ctx.prisma.medicationAdministration.updateMany({ where: { orderId }, data: { status: 'MISSED' } })).rejects.toThrow(/append-only/);
        const mar = await get(`/admissions/${adm.id}/mar?date=${dose.day}`, nurse).expect(200);
        expect(mar.body.orders.find((x: { orderId: string }) => x.orderId === orderId).doses[0]).toMatchObject({ status: 'ADMINISTERED', recordedBy: expect.any(String) });
      });

      it('records as-needed doses without a schedule', async () => {
        await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: prnId, status: 'ADMINISTERED' }).expect(201);
        await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: prnId, status: 'ADMINISTERED' }).expect(201);
        expect((await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: prnId, scheduledFor: dose.iso, status: 'ADMINISTERED' }).expect(400)).body.error.code).toBe('NOT_A_SCHEDULED_DOSE');
        expect((await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: prnId, status: 'WITHHELD', reason: 'Not needed' }).expect(400)).body.error.code).toBe('INVALID_ADMINISTRATION');
        const mar = await get(`/admissions/${adm.id}/mar`, nurse).expect(200);
        expect(mar.body.orders.find((x: { orderId: string }) => x.orderId === prnId).asNeededDoses).toHaveLength(2);
      });

      it('never lets a charted order be edited; it is stopped instead', async () => {
        await expect(ctx.prisma.medicationOrder.update({ where: { id: orderId }, data: { dose: '2 g' } })).rejects.toThrow(/cannot be edited/);
        await post(`/admissions/${adm.id}/medication-orders/${prnId}/stop`, c.doc, { reason: 'no' }).expect(400);
        const res = await post(`/admissions/${adm.id}/medication-orders/${prnId}/stop`, c.doc, { reason: 'Fever settled' }).expect(201);
        expect(res.body.stoppedAt).toBeTruthy();
        expect((await post(`/admissions/${adm.id}/medication-orders/${prnId}/stop`, c.doc, { reason: 'Again' }).expect(409)).body.error.code).toBe('ORDER_STOPPED');
        expect((await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: prnId, status: 'ADMINISTERED' }).expect(409)).body.error.code).toBe('ORDER_STOPPED');
        await expect(ctx.prisma.medicationOrder.update({ where: { id: prnId }, data: { stopReason: 'Changed' } })).rejects.toThrow(/stopped medication order/);
      });

      it('records a withheld scheduled dose with its reason', async () => {
        const d2 = soon();
        const o2 = (await post(`/admissions/${adm.id}/medication-orders`, c.doc, { medicineName: 'Enoxaparin', strength: '40 mg', dose: '40 mg', route: 'SC', frequency: 'Once daily', scheduleTimes: [d2.time] }).expect(201)).body.id;
        const res = await post(`/admissions/${adm.id}/administrations`, nurse, { orderId: o2, scheduledFor: d2.iso, status: 'WITHHELD', reason: 'Platelets low; doctor informed' }).expect(201);
        expect(res.body).toMatchObject({ status: 'WITHHELD', administeredAt: null });
      });

      it('lets ordered investigations and prescriptions use the inpatient visit', async () => {
        const con = await post(`/visits/${adm.visit.id}/consultation`, c.doc).expect(201);
        await post(`/consultations/${con.body.id}/prescriptions`, c.doc, { items: [{ medicineName: 'Amoxicillin', strength: '500 mg', form: 'Capsule', dose: '1 capsule', route: 'Oral', frequency: 'Three times a day', durationDays: 5, quantity: 15, timing: 'AFTER_FOOD' }] }).expect(201);
      });
    });

    // ───────────── Discharge ─────────────
    describe('discharge', () => {
      let portal: Awaited<ReturnType<typeof portalPatient>>;
      let stay: { id: string; visit: { id: string }; patientId: string };

      beforeAll(async () => {
        portal = await portalPatient(ctx);
        stay = await admitted('A3', portal.patientId);
        await post(`/admissions/${stay.id}/transfer`, c.reception, { bedId: beds.A4, reason: 'Closer to the nursing station' }).expect(201);
      });

      it('needs a signed discharge summary before approval', async () => {
        expect((await post(`/admissions/${stay.id}/approve-discharge`, c.doc).expect(409)).body.error.code).toBe('DISCHARGE_SUMMARY_REQUIRED');
      });

      it('keeps the summary and approval to the attending doctor', async () => {
        expect((await put(`/admissions/${stay.id}/discharge-summary`, c.doc2, summary).expect(403)).body.error.code).toBe('NOT_ATTENDING_DOCTOR');
        await put(`/admissions/${stay.id}/discharge-summary`, nurse, summary).expect(403);
        await post(`/admissions/${stay.id}/approve-discharge`, c.reception).expect(403);
      });

      it('drafts, edits and signs the summary', async () => {
        await put(`/admissions/${stay.id}/discharge-summary`, c.doc, { ...summary, finalDiagnosis: 'x' }).expect(400);
        expect((await post(`/admissions/${stay.id}/discharge-summary/finalize`, c.doc, {}).expect(409)).body.error.code).toBe('NO_SUMMARY');
        await put(`/admissions/${stay.id}/discharge-summary`, c.doc, summary).expect(200);
        await put(`/admissions/${stay.id}/discharge-summary`, c.doc, { ...summary, conditionAtDischarge: 'Stable, walking unaided' }).expect(200);
        const res = await post(`/admissions/${stay.id}/discharge-summary/finalize`, c.doc, { releasedToPatient: false }).expect(201);
        expect(res.body).toMatchObject({ status: 'FINAL', releasedToPatient: false });
        expect((await put(`/admissions/${stay.id}/discharge-summary`, c.doc, summary).expect(409)).body.error.code).toBe('SUMMARY_FINAL');
        await expect(ctx.prisma.dischargeSummary.update({ where: { admissionId: stay.id }, data: { finalDiagnosis: 'Changed' } })).rejects.toThrow(/final discharge summary/);
      });

      it('saves no copy while the summary is not released', async () => {
        await ctx.app.get(OutboxWorker).drain();
        expect(await ctx.prisma.document.count({ where: { sourceId: stay.id, kind: 'DISCHARGE_SUMMARY' } })).toBe(0);
      });

      it('keeps an unreleased summary from the patient', async () => {
        const mine = (await ctx.http().get(`${API}/patients/me/admissions`).set(portal.auth()).expect(200)).body;
        expect(mine[0]).toMatchObject({ status: 'ADMITTED', dischargeSummary: null });
        expect(mine[0].ward).toContain('bed A4');
      });

      it('releases it later', async () => {
        await post(`/admissions/${stay.id}/discharge-summary/release`, c.doc).expect(201);
        const mine = (await ctx.http().get(`${API}/patients/me/admissions`).set(portal.auth()).expect(200)).body;
        expect(mine[0].dischargeSummary).toMatchObject({ finalDiagnosis: summary.finalDiagnosis, conditionAtDischarge: 'Stable, walking unaided' });
        await ctx.app.get(OutboxWorker).drain();
        expect(await ctx.prisma.document.findMany({ where: { sourceId: stay.id, kind: 'DISCHARGE_SUMMARY' } })).toEqual([expect.objectContaining({ status: 'CURRENT', releasedToPatient: true })]);
      });

      it('cannot be discharged before approval', async () => {
        expect((await post(`/admissions/${stay.id}/discharge`, c.reception).expect(409)).body.error.code).toBe('DISCHARGE_NOT_APPROVED');
      });

      it('approves and discharges, releasing the bed and closing the chart', async () => {
        await post(`/admissions/${stay.id}/nurses`, nurse, {}).expect(201);
        await post(`/admissions/${stay.id}/medication-orders`, c.doc, { medicineName: 'Amoxicillin', dose: '500 mg', route: 'Oral', frequency: 'Three times a day', scheduleTimes: ['08:00', '14:00', '22:00'] }).expect(201);
        expect((await post(`/admissions/${stay.id}/approve-discharge`, c.doc).expect(201)).body.status).toBe('DISCHARGE_APPROVED');
        const res = await post(`/admissions/${stay.id}/discharge`, c.reception).expect(201);
        expect(res.body).toMatchObject({ status: 'DISCHARGED', bed: null });
        expect(res.body.billing.note).toContain('billing');
        expect((await ctx.prisma.bed.findUniqueOrThrow({ where: { id: beds.A4 } })).status).toBe('CLEANING');
        expect(await ctx.prisma.nursingAssignment.count({ where: { admissionId: stay.id, endAt: null } })).toBe(0);
        expect(await ctx.prisma.medicationOrder.count({ where: { admissionId: stay.id, stoppedAt: null } })).toBe(0);
        expect((await ctx.prisma.visit.findUniqueOrThrow({ where: { id: stay.visit.id } })).status).toBe('COMPLETED');
        expect(await ctx.prisma.transactionalOutbox.count({ where: { eventType: 'patient.discharged', aggregateId: stay.id } })).toBe(1);
      });

      it('stops nursing writes after discharge', async () => {
        expect((await post(`/admissions/${stay.id}/observations`, nurse, { pulse: 80 }).expect(409)).body.error.code).toBe('ADMISSION_NOT_ACTIVE');
        await post(`/admissions/${stay.id}/transfer`, c.reception, { bedId: beds.A5, reason: 'Too late' }).expect(409);
        await post(`/admissions/${stay.id}/discharge`, c.reception).expect(409);
      });

      it('bills each bed stay by days at the rate in force when it began, without an OPD fee', async () => {
        const res = await get(`/billing/visits/${stay.visit.id}/charges`, billing).expect(200);
        const lines = res.body.charges.map((x: { sourceType: string; quantity: number; unitPrice: number }) => [x.sourceType, x.quantity, x.unitPrice]);
        expect(lines).toEqual([['BED', 1, 1500], ['BED', 1, 1500]]);
        const inv = await post('/billing/invoices', billing, { patientId: portal.patientId, visitId: stay.visit.id }).expect(201);
        expect(inv.body.total).toBe(3000);
        expect((await get(`/billing/visits/${stay.visit.id}/charges`, billing).expect(200)).body.charges).toEqual([]);
      });

      it('shows the stay on the patient journey', async () => {
        const staff = await get(`/patients/${portal.patientId}/timeline?kinds=admission`, c.doc).expect(200);
        expect(staff.body.events.map((e: { event: string }) => e.event)).toEqual(expect.arrayContaining(['admission.requested', 'admission.created', 'bed.allocated', 'admission.discharge_approved', 'patient.discharged', 'discharge_summary.released']));
        const mine = await ctx.http().get(`${API}/patients/me/timeline`).set(portal.auth()).expect(200);
        const ev = mine.body.events.map((e: { event: string }) => e.event);
        expect(ev).toEqual(expect.arrayContaining(['admission.created', 'patient.discharged']));
        expect(ev).not.toContain('admission.requested');
      });

      it('lets the patient see only their own stays', async () => {
        const other = await portalPatient(ctx);
        expect((await ctx.http().get(`${API}/patients/me/admissions`).set(other.auth()).expect(200)).body).toEqual([]);
      });
    });
  });

  it('keeps nurses of another hospital out', async () => {
    const s = await admitted('A5');
    await post(`/admissions/${s.id}/nurses`, nurseB, {}, c.hospB.id).expect(404);
    await post(`/admissions/${s.id}/nurses`, nurseB, {}).expect(403);
    await get('/beds', pharmacist).expect(403);
  });
});
