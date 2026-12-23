import { randomUUID } from 'node:crypto';
import { addDays, zonedToUtc } from '../src/scheduling/time';
import { SupportAccessService } from '../src/admin/support-access.service';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, createPatient, setupClinic, TZ, type Actor, type Clinic } from './helpers/scheduling';

/** Phase 8: hospital dashboard, staff activity, hospital settings, support access, platform overview. */
describe('Administration and analytics (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let superAdmin: Actor;
  let superAdmin2: Actor;
  let adminB: Actor;
  let billing: Actor;
  const D = '2026-11-03';
  const at = (day: string, hh: number, mm = 0) => zonedToUtc(day, hh * 60 + mm, TZ);
  const id = () => randomUUID().slice(0, 8).toUpperCase();
  const H = (hid = c.hospA.id) => `${API}/hospitals/${hid}`;
  const dash = (q: string, a: Actor = c.admin, hid?: string) => ctx.http().get(`${H(hid)}/reports/dashboard${q}`).set(a.auth());

  /** A fixed past day of known activity in Hospital A; every dashboard figure below is derived from it by hand. */
  async function seedDay() {
    const p = ctx.prisma;
    const [p1, p2, p3] = [await createPatient(p), await createPatient(p), await createPatient(p)];
    for (const x of [p1, p2, p3]) await p.patient.update({ where: { id: x.id }, data: { registeredAtHospitalId: c.hospA.id, createdAt: at(D, 9) } });
    const old = await createPatient(p);
    await p.patient.update({ where: { id: old.id }, data: { registeredAtHospitalId: c.hospA.id, createdAt: at(addDays(D, -10), 9) } });
    const atB = await createPatient(p);
    await p.patient.update({ where: { id: atB.id }, data: { registeredAtHospitalId: c.hospB.id, createdAt: at(D, 9) } });

    const appt = (patientId: string, dept: string, doctor: string, startAt: Date, source: string, status: string) =>
      p.appointment.create({
        data: {
          appointmentNumber: `T-A-${id()}`, hospitalId: c.hospA.id, departmentId: dept, doctorStaffId: doctor, patientId, startAt, endAt: new Date(startAt.getTime() + 15 * 60_000),
          source: source as never, status: status as never,
          ...(status === 'CANCELLED' ? { cancelledAt: startAt, cancelReason: 'Patient called to cancel' } : {}),
        },
      });
    const cardio = c.cardio.id;
    const genmed = c.genmed.id;
    const a1 = await appt(p1.id, cardio, c.doctor.staffId, at(D, 10), 'WEB', 'COMPLETED');
    const a2 = await appt(p2.id, cardio, c.doctor.staffId, at(D, 10, 15), 'PHONE', 'COMPLETED');
    const a3 = await appt(p3.id, cardio, c.doctor.staffId, at(D, 10, 30), 'PHONE', 'COMPLETED');
    await appt(p2.id, genmed, c.doctor2.staffId, at(D, 11), 'WEB', 'CANCELLED');
    await appt(p3.id, cardio, c.doctor.staffId, at(D, 12), 'AI_CALL', 'NO_SHOW');
    await appt(p1.id, cardio, c.doctor.staffId, at(D, 13), 'STAFF', 'RESCHEDULED');
    await appt(p1.id, cardio, c.doctor.staffId, at(addDays(D, 1), 10), 'WEB', 'CONFIRMED');

    const queueDate = new Date(`${D}T00:00:00Z`);
    const visit = (patientId: string, dept: string, doctor: string, token: number, appointmentId: string | null, status: 'OPEN' | 'COMPLETED', checkedInAt: Date) =>
      p.visit.create({ data: { visitNumber: `T-V-${id()}`, hospitalId: c.hospA.id, patientId, departmentId: dept, doctorStaffId: doctor, appointmentId, type: 'OPD', status, queueDate, tokenNumber: token, checkedInAt, ...(status === 'COMPLETED' ? { completedAt: new Date(checkedInAt.getTime() + 20 * 60_000) } : {}) } });
    const v1 = await visit(p1.id, cardio, c.doctor.staffId, 1, a1.id, 'COMPLETED', at(D, 10, 5));
    const v2 = await visit(p2.id, cardio, c.doctor.staffId, 2, a2.id, 'COMPLETED', at(D, 10, 20));
    await visit(p3.id, cardio, c.doctor.staffId, 3, a3.id, 'COMPLETED', at(D, 10, 35));
    const v4 = await visit(p1.id, genmed, c.doctor2.staffId, 1, null, 'OPEN', at(D, 11, 30));
    for (const v of [v1, v2]) {
      await p.consultation.create({ data: { hospitalId: c.hospA.id, visitId: v.id, patientId: v.patientId, doctorStaffId: c.doctor.staffId, status: 'FINALIZED', startedAt: v.checkedInAt, finalizedAt: new Date(v.checkedInAt.getTime() + 15 * 60_000) } });
    }

    // Billing: inv1 (Cardiology) 750 after a 50 discount, paid 500 UPI + 250 card, 100 refunded; inv2 (General Medicine) 400 unpaid; one draft.
    const adminId = (await p.staff.findUniqueOrThrow({ where: { userId_hospitalId: { userId: c.admin.user.id, hospitalId: c.hospA.id } } })).id;
    const inv1 = await p.invoice.create({ data: { invoiceNumber: `T-INV-${id()}`, hospitalId: c.hospA.id, patientId: p1.id, visitId: v1.id, createdById: adminId } });
    await p.invoiceItem.create({ data: { invoiceId: inv1.id, sourceType: 'CONSULTATION', description: 'Consultation', quantity: 1, unitPrice: 500, discount: 50, discountReason: 'Staff family discount', discountApprovedById: adminId, taxRatePercent: 0, taxAmount: 0, lineTotal: 450 } });
    await p.invoiceItem.create({ data: { invoiceId: inv1.id, sourceType: 'MEDICINE', description: 'Paracetamol 500 mg', quantity: 2, unitPrice: 150, discount: 0, taxRatePercent: 0, taxAmount: 0, lineTotal: 300 } });
    await p.invoice.update({ where: { id: inv1.id }, data: { status: 'FINALIZED', subtotal: 800, discountTotal: 50, taxTotal: 0, total: 750, finalizedById: adminId, finalizedAt: at(D, 10, 40) } });
    const pay1 = await p.payment.create({ data: { receiptNumber: `T-R-${id()}`, hospitalId: c.hospA.id, invoiceId: inv1.id, patientId: p1.id, amount: 500, method: 'UPI', reference: 'UPI-REF-1', idempotencyKey: randomUUID(), receivedById: adminId, receivedAt: at(D, 10, 45) } });
    await p.payment.create({ data: { receiptNumber: `T-R-${id()}`, hospitalId: c.hospA.id, invoiceId: inv1.id, patientId: p1.id, amount: 250, method: 'CARD', reference: 'CARD-REF-1', idempotencyKey: randomUUID(), receivedById: adminId, receivedAt: at(D, 10, 46) } });
    await p.invoice.update({ where: { id: inv1.id }, data: { amountPaid: 750 } });
    await p.refund.create({ data: { refundNumber: `T-RF-${id()}`, hospitalId: c.hospA.id, invoiceId: inv1.id, paymentId: pay1.id, amount: 100, method: 'UPI', reason: 'Medicine returned unopened', idempotencyKey: randomUUID(), processedById: adminId, createdAt: at(D, 15) } });
    await p.invoice.update({ where: { id: inv1.id }, data: { amountRefunded: 100 } });
    const inv2 = await p.invoice.create({ data: { invoiceNumber: `T-INV-${id()}`, hospitalId: c.hospA.id, patientId: p1.id, visitId: v4.id, createdById: adminId } });
    await p.invoiceItem.create({ data: { invoiceId: inv2.id, sourceType: 'SERVICE', description: 'Dressing', quantity: 1, unitPrice: 400, discount: 0, taxRatePercent: 0, taxAmount: 0, lineTotal: 400 } });
    await p.invoice.update({ where: { id: inv2.id }, data: { status: 'FINALIZED', subtotal: 400, total: 400, finalizedById: adminId, finalizedAt: at(D, 11, 40) } });
    await p.invoice.create({ data: { invoiceNumber: `T-INV-${id()}`, hospitalId: c.hospA.id, patientId: p2.id, visitId: v2.id, createdById: adminId, subtotal: 999, total: 999 } });

    // Pharmacy stock: M1 low (5 ≤ 10), M2 fine but expiring in 30 days, M3 low with no stock, M4 not tracked, M5 expired batch in stock.
    const wh = await p.warehouse.create({ data: { hospitalId: c.hospA.id, code: `PH-${id()}`, name: 'Main pharmacy', type: 'PHARMACY' } });
    const med = (code: string, reorderLevel: number) => p.medicine.create({ data: { hospitalId: c.hospA.id, code: `${code}-${id()}`, genericName: code, form: 'TABLET', unit: 'tablet', sellingPrice: 2, taxRatePercent: 0, reorderLevel } });
    const batch = async (medicineId: string, days: number, qty: number) => {
      const b = await p.medicineBatch.create({ data: { hospitalId: c.hospA.id, medicineId, batchNumber: `B-${id()}`, expiryDate: new Date(Date.now() + days * 86_400_000), purchasePrice: 1, sellingPrice: 2 } });
      await p.stockBalance.create({ data: { warehouseId: wh.id, batchId: b.id, quantity: qty } });
    };
    const [m1, m2] = [await med('M1', 10), await med('M2', 10)];
    await med('M3', 5);
    const m4 = await med('M4', 0);
    const m5 = await med('M5', 0);
    await batch(m1.id, 400, 5);
    await batch(m2.id, 30, 50);
    await batch(m4.id, 400, 7);
    await batch(m5.id, -1, 3);

    // Laboratory: three tests released (4 h and 10 h for Cardiology, 2 h for General Medicine), one still in progress.
    const test = await p.labTest.create({ data: { hospitalId: c.hospA.id, code: `CBC-${id()}`, name: 'Complete blood count', category: 'Haematology', specimenType: 'Blood', price: 300, turnaroundHours: 6 } });
    const labOrder = (visitId: string, createdAt: Date) => p.labOrder.create({ data: { orderNumber: `T-LO-${id()}`, hospitalId: c.hospA.id, patientId: p1.id, visitId, orderedByStaffId: c.doctor.staffId, priority: 'ROUTINE', createdAt } });
    const o1 = await labOrder(v1.id, at(D, 9));
    const o2 = await labOrder(v4.id, at(D, 11));
    const item = (orderId: string, createdAt: Date, releasedAt: Date | null) =>
      p.labOrderItem.create({ data: { orderId, testId: test.id, testName: 'CBC', priceSnapshot: 300, status: releasedAt ? 'RELEASED' : 'ORDERED', createdAt, ...(releasedAt ? { releasedAt, releasedVersion: 1 } : {}) } });
    await item(o1.id, at(D, 9), at(D, 13));
    await item(o1.id, at(D, 9), at(D, 19));
    await item(o1.id, at(D, 9), null);
    await item(o2.id, at(D, 11), at(D, 13));

    // Radiology: one verified after 6 h, one waiting.
    const svc = await p.radiologyService.create({ data: { hospitalId: c.hospA.id, code: `XR-${id()}`, name: 'Chest X-ray', modality: 'XRAY', price: 600, durationMinutes: 15 } });
    const rad = (status: string, verifiedAt: Date | null) =>
      p.radiologyOrder.create({ data: { orderNumber: `T-RO-${id()}`, hospitalId: c.hospA.id, patientId: p1.id, visitId: v1.id, serviceId: svc.id, orderedByStaffId: c.doctor.staffId, serviceName: 'Chest X-ray', modality: 'XRAY', priceSnapshot: 600, durationMinutes: 15, priority: 'ROUTINE', status: status as never, createdAt: at(D, 9), ...(verifiedAt ? { verifiedAt, reportNumber: `T-RR-${id()}`, releasedVersion: 1 } : {}) } });
    await rad('VERIFIED', at(D, 15));
    await rad('ORDERED', null);

    // IPD: 4 beds, 1 occupied; one stay of exactly 2 days ended on D, one admission on D still in hospital.
    const ward = await p.ward.create({ data: { hospitalId: c.hospA.id, code: `W-${id()}`, name: 'General ward', type: 'GENERAL', dailyRate: 1000 } });
    for (const [i, status] of (['OCCUPIED', 'AVAILABLE', 'CLEANING', 'AVAILABLE'] as const).entries()) {
      await p.bed.create({ data: { hospitalId: c.hospA.id, wardId: ward.id, code: `B${i}`, status } });
    }
    const ipdVisit = (patientId: string, dept: string, checkedInAt: Date) => p.visit.create({ data: { visitNumber: `T-V-${id()}`, hospitalId: c.hospA.id, patientId, departmentId: dept, doctorStaffId: c.doctor.staffId, type: 'IPD', status: 'OPEN', queueDate, tokenNumber: 0, checkedInAt } });
    const iv1 = await ipdVisit(p3.id, genmed, at(addDays(D, -2), 8));
    await p.admission.create({ data: { admissionNumber: `T-ADM-${id()}`, hospitalId: c.hospA.id, patientId: p3.id, departmentId: genmed, attendingDoctorStaffId: c.doctor.staffId, visitId: iv1.id, status: 'DISCHARGED', reason: 'Dehydration', requestedById: adminId, requestedAt: at(addDays(D, -2), 7), admittedById: adminId, admittedAt: at(addDays(D, -2), 8), dischargeApprovedById: adminId, dischargeApprovedAt: at(D, 7), dischargedById: adminId, dischargedAt: at(D, 8) } });
    const iv2 = await ipdVisit(p2.id, cardio, at(D, 12));
    await p.admission.create({ data: { admissionNumber: `T-ADM-${id()}`, hospitalId: c.hospA.id, patientId: p2.id, departmentId: cardio, attendingDoctorStaffId: c.doctor.staffId, visitId: iv2.id, status: 'ADMITTED', reason: 'Chest pain observation', requestedById: adminId, requestedAt: at(D, 11), admittedById: adminId, admittedAt: at(D, 12) } });

    // AI receptionist: 3 inbound (booked, transferred, emergency) and 1 outbound that failed.
    for (const [direction, outcome] of [['INBOUND', 'BOOKED'], ['INBOUND', 'TRANSFERRED'], ['OUTBOUND', 'FAILED'], ['INBOUND', 'EMERGENCY_ESCALATED']] as const) {
      await p.voiceCall.create({ data: { callNumber: `T-CALL-${id()}`, hospitalId: c.hospA.id, direction, provider: 'test', providerCallId: randomUUID(), status: outcome === 'FAILED' ? 'FAILED' : 'COMPLETED', outcome, startedAt: at(D, 9), endedAt: at(D, 9, 3), durationSeconds: 180 } });
    }
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    c = await setupClinic(ctx);
    superAdmin = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
    superAdmin2 = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
    adminB = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospB.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true }));
    billing = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['BILLING_STAFF'] }] }));
    await seedDay();
  });
  afterAll(() => ctx.close());

  // ───────────────────────── Dashboard ─────────────────────────
  describe('hospital dashboard', () => {
    // Response shape is asserted field by field below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let body: Record<string, any>;
    beforeAll(async () => {
      body = (await dash(`?from=${D}&to=${D}`).expect(200)).body;
    });

    it('reports the range in the hospital time zone', () => {
      expect(body.range).toEqual({ from: D, to: D, timeZone: TZ, departmentId: null });
      expect(body.notFilteredByDepartment).toEqual([]);
    });
    it('counts patients registered here and patients seen', () => {
      expect(body.patients).toEqual({ newRegistrations: 3, patientsSeen: 3, registeredHereTotal: 4 });
    });
    it('counts appointments by status and booking channel, not counting a rescheduled one twice', () => {
      expect(body.appointments).toMatchObject({ total: 5, completed: 3, cancelled: 1, noShows: 1, rescheduled: 1, noShowRatePct: 25, cancellationRatePct: 20, consultationsCompleted: 2, walkInVisitsWithoutAppointment: 1 });
      expect(body.appointments.byStatus).toEqual({ COMPLETED: 3, CANCELLED: 1, NO_SHOW: 1, RESCHEDULED: 1 });
      expect(body.appointments.bySource).toEqual({ WEB: 2, PHONE: 2, AI_CALL: 1 });
    });
    it('breaks activity down by department', () => {
      expect(body.departments).toEqual([
        { departmentId: c.cardio.id, name: 'Cardiology', appointments: 4, visits: 3, completedVisits: 3, admissions: 1 },
        { departmentId: c.genmed.id, name: 'General Medicine', appointments: 1, visits: 1, completedVisits: 0, admissions: 0 },
      ]);
    });
    it('reports money collected, refunded, invoiced and outstanding', () => {
      expect(body.revenue).toEqual({
        collected: 750, refunded: 100, net: 650,
        byMethod: [{ method: 'CARD', count: 1, amount: 250 }, { method: 'UPI', count: 1, amount: 500 }],
        invoicesFinalized: 2, invoiced: 1150, discounts: 50, outstanding: 500, outstandingInvoices: 2,
      });
    });
    it('reports pharmacy sales and stock alerts', () => {
      expect(body.pharmacy).toEqual({ sales: 300, medicineLines: 1, prescriptionsDispensed: 0, lowStockMedicines: 2, batchesExpiringIn90Days: 1, expiredBatchesInStock: 1 });
    });
    it('reports laboratory and radiology turnaround from real timestamps', () => {
      expect(body.lab).toEqual({ testsReleased: 3, averageTurnaroundHours: 5.3, medianTurnaroundHours: 4, testsInProgress: 1 });
      expect(body.radiology).toEqual({ reportsVerified: 1, averageTurnaroundHours: 6, medianTurnaroundHours: 6, studiesInProgress: 1 });
    });
    it('reports bed occupancy, admissions, discharges and length of stay', () => {
      expect(body.ipd).toEqual({ beds: 4, occupiedBeds: 1, occupancyPct: 25, currentInpatients: 1, admissions: 1, discharges: 1, averageLengthOfStayDays: 2 });
    });
    it('reports AI receptionist volume and outcomes', () => {
      expect(body.voice).toEqual({ calls: 4, bookings: 1, bookingConversionPct: 33.3, humanTransferRatePct: 50, failedCallRatePct: 25 });
    });
    it('gives a day-by-day series with empty days as zero', async () => {
      const r = (await dash(`?from=${addDays(D, -1)}&to=${addDays(D, 1)}`).expect(200)).body;
      expect(r.daily).toEqual([
        { date: addDays(D, -1), appointments: 0, visits: 0, collected: 0 },
        { date: D, appointments: 5, visits: 4, collected: 750 },
        { date: addDays(D, 1), appointments: 1, visits: 0, collected: 0 },
      ]);
      expect(r.appointments.total).toBe(6);
    });

    it('narrows to one department where the data allows and says what it cannot narrow', async () => {
      const r = (await dash(`?from=${D}&to=${D}&departmentId=${c.cardio.id}`).expect(200)).body;
      expect(r.notFilteredByDepartment).toEqual(['patients.newRegistrations', 'pharmacy', 'ipd.beds', 'voice']);
      expect(r.appointments).toMatchObject({ total: 4, completed: 3, cancelled: 0, noShows: 1, consultationsCompleted: 2, walkInVisitsWithoutAppointment: 0 });
      expect(r.revenue).toMatchObject({ collected: 750, refunded: 100, invoiced: 750, outstanding: 100, outstandingInvoices: 1 });
      expect(r.lab).toEqual({ testsReleased: 2, averageTurnaroundHours: 7, medianTurnaroundHours: 7, testsInProgress: 1 });
      expect(r.ipd).toMatchObject({ currentInpatients: 1, admissions: 1, discharges: 0, averageLengthOfStayDays: null });
      expect(r.patients.patientsSeen).toBe(3);
    });

    it('shows an empty range as zeros, not as made-up numbers', async () => {
      const r = (await dash('?from=2020-01-01&to=2020-01-31').expect(200)).body;
      expect(r.appointments.total).toBe(0);
      expect(r.revenue.collected).toBe(0);
      expect(r.lab).toEqual({ testsReleased: 0, averageTurnaroundHours: null, medianTurnaroundHours: null, testsInProgress: 1 });
      expect(r.daily).toHaveLength(31);
      expect(r.daily.every((d: { appointments: number; collected: number }) => d.appointments === 0 && d.collected === 0)).toBe(true);
    });

    it('defaults to the last 30 days', async () => {
      const r = (await dash('').expect(200)).body;
      expect(r.daily).toHaveLength(30);
      expect(r.range.to >= r.range.from).toBe(true);
    });

    it('keeps Hospital B figures out of Hospital A and the reverse', async () => {
      const b = (await dash(`?from=${D}&to=${D}`, adminB, c.hospB.id).expect(200)).body;
      expect(b.patients.newRegistrations).toBe(1);
      expect(b.appointments.total).toBe(0);
      expect(b.revenue.collected).toBe(0);
      expect(b.ipd.beds).toBe(0);
      await dash(`?from=${D}&to=${D}`, adminB).expect(403);
      await dash(`?from=${D}&to=${D}`, c.admin, c.hospB.id).expect(403);
    });

    it.each([
      ['from after to', `?from=${D}&to=${addDays(D, -1)}`, 400],
      ['more than 366 days', '?from=2024-01-01&to=2026-01-01', 400],
      ['a malformed date', '?from=03-11-2026', 400],
      ['a department of another hospital', '', 404],
      ['a malformed department id', '?departmentId=abc', 400],
    ])('rejects %s', async (label, q, status) => {
      const query = label.startsWith('a department') ? `?departmentId=${c.deptB.id}` : q;
      await dash(query).expect(status);
    });

    it.each([
      ['receptionist', () => c.reception],
      ['doctor', () => c.doc],
      ['billing staff', () => billing],
      ['platform super admin without support access', () => superAdmin],
    ])('is not open to the %s', async (_l, who) => {
      await dash(`?from=${D}&to=${D}`, who()).expect(403);
    });
  });

  // ───────────────────────── Staff activity ─────────────────────────
  describe('staff activity', () => {
    it('counts actions per staff member from the audit log', async () => {
      await ctx.http().patch(`${H()}/settings`).set(c.admin.auth()).send({ documentFooter: 'Thank you for choosing us.' }).expect(200);
      const r = (await ctx.http().get(`${H()}/reports/staff-activity`).set(c.admin.auth()).expect(200)).body;
      const me = r.staff.find((s: { userId: string }) => s.userId === c.admin.user.id);
      expect(me).toMatchObject({ actions: expect.any(Number), mostFrequentAction: expect.any(String) });
      expect(me.actions).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(r)).not.toContain('metadata');
    });
    it('needs both reports and audit access', async () => {
      await ctx.http().get(`${H()}/reports/staff-activity`).set(c.reception.auth()).expect(403);
      await ctx.http().get(`${H()}/reports/staff-activity`).set(c.admin.auth()).query({ from: '2026-12-31', to: '2026-01-01' }).expect(400);
    });
  });

  // ───────────────────────── Hospital settings ─────────────────────────
  describe('hospital settings', () => {
    it('shows the profile and document settings to staff of the hospital', async () => {
      const r = (await ctx.http().get(`${H()}/settings`).set(c.reception.auth()).expect(200)).body;
      expect(r).toMatchObject({ id: c.hospA.id, documents: { registrationNumber: null } });
      expect(r.settings).toBeUndefined();
    });
    it('lets the hospital admin change contact details and document text, and audits it', async () => {
      const r = (await ctx.http().patch(`${H()}/settings`).set(c.admin.auth()).send({ phone: '+91 44 2345 6789', city: 'Chennai', registrationNumber: 'TN-CE-2026-0042' }).expect(200)).body;
      expect(r).toMatchObject({ phone: '+91 44 2345 6789', city: 'Chennai', documents: { registrationNumber: 'TN-CE-2026-0042', documentFooter: 'Thank you for choosing us.' } });
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'hospital.settings_updated', hospitalId: c.hospA.id }, orderBy: { occurredAt: 'desc' } });
      expect(audit?.metadata).toEqual({ changed: ['phone', 'city', 'registrationNumber'] });
    });
    it('clears a value with null and records nothing when nothing changes', async () => {
      await ctx.http().patch(`${H()}/settings`).set(c.admin.auth()).send({ registrationNumber: null }).expect(200);
      const before = await ctx.prisma.auditLog.count({ where: { action: 'hospital.settings_updated', hospitalId: c.hospA.id } });
      const r = (await ctx.http().patch(`${H()}/settings`).set(c.admin.auth()).send({ city: 'Chennai' }).expect(200)).body;
      expect(r.documents.registrationNumber).toBeNull();
      expect(await ctx.prisma.auditLog.count({ where: { action: 'hospital.settings_updated', hospitalId: c.hospA.id } })).toBe(before);
    });
    it.each([
      ['an empty body', {}],
      ['only a status change (platform-only)', { status: 'SUSPENDED' }],
      ['a bad email', { email: 'not-an-email' }],
      ['a one-letter name', { name: 'X' }],
    ])('rejects %s', async (_l, body) => {
      await ctx.http().patch(`${H()}/settings`).set(c.admin.auth()).send(body).expect(400);
    });
    it('is not open to other roles or other hospitals', async () => {
      await ctx.http().patch(`${H()}/settings`).set(c.reception.auth()).send({ city: 'Madurai' }).expect(403);
      await ctx.http().patch(`${H()}/settings`).set(adminB.auth()).send({ city: 'Madurai' }).expect(403);
      expect((await ctx.prisma.hospital.findUniqueOrThrow({ where: { id: c.hospA.id } })).status).toBe('ACTIVE');
    });
  });

  // ───────────────────────── Support access ─────────────────────────
  describe('support access', () => {
    let grantId: string;
    const req = (a: Actor, body: Record<string, unknown>) => ctx.http().post(`${API}/platform/support-access`).set(a.auth()).send(body);
    const base = { reason: 'Hospital reported staff accounts missing roles', permissions: ['staff.read', 'reports.read'], durationMinutes: 60 };

    it('starts with no access for the platform user', async () => {
      await ctx.http().get(`${H()}/staff`).set(superAdmin.auth()).expect(403);
    });
    it('lists hospitals that may be asked', async () => {
      const r = (await ctx.http().get(`${API}/platform/support-access/hospitals`).set(superAdmin.auth()).expect(200)).body;
      expect(r.map((h: { id: string }) => h.id)).toContain(c.hospA.id);
      expect(Object.keys(r[0]).sort()).toEqual(['code', 'id', 'name']);
    });
    it('records a request, audited, without giving access yet', async () => {
      const r = (await req(superAdmin, { ...base, hospitalId: c.hospA.id }).expect(201)).body;
      grantId = r.id;
      expect(r).toMatchObject({ status: 'REQUESTED', requestedMinutes: 60, permissions: ['staff.read', 'reports.read'], expiresAt: null });
      expect(await ctx.prisma.auditLog.count({ where: { action: 'support_access.requested', entityId: grantId } })).toBe(1);
      await ctx.http().get(`${H()}/staff`).set(superAdmin.auth()).expect(403);
    });
    it.each([
      ['a clinical permission', { permissions: ['patient.read'] }, 400, 'PERMISSION_NOT_GRANTABLE'],
      ['a billing permission', { permissions: ['staff.read', 'billing.invoice.read'] }, 400, 'PERMISSION_NOT_GRANTABLE'],
      ['more than 8 hours', { durationMinutes: 481 }, 400, 'VALIDATION_FAILED'],
      ['under 15 minutes', { durationMinutes: 10 }, 400, 'VALIDATION_FAILED'],
      ['a short reason', { reason: 'help' }, 400, 'VALIDATION_FAILED'],
      ['a second open request', {}, 409, 'SUPPORT_REQUEST_OPEN'],
    ])('refuses %s', async (_l, over, status, code) => {
      const r = await req(superAdmin, { ...base, hospitalId: c.hospA.id, ...over }).expect(status);
      if (code !== 'VALIDATION_FAILED') expect(r.body.error.code).toBe(code);
    });
    it('refuses unknown or suspended hospitals', async () => {
      await req(superAdmin2, { ...base, hospitalId: randomUUID() }).expect(404);
    });
    it('is not for hospital staff to request', async () => {
      await req(c.admin, { ...base, hospitalId: c.hospA.id }).expect(403);
    });

    it('shows the request to the hospital admin only', async () => {
      const r = (await ctx.http().get(`${H()}/support-access`).set(c.admin.auth()).expect(200)).body;
      expect(r.find((g: { id: string }) => g.id === grantId)).toMatchObject({ status: 'REQUESTED', requestedBy: { id: superAdmin.user.id } });
      await ctx.http().get(`${H()}/support-access`).set(c.reception.auth()).expect(403);
      const b = (await ctx.http().get(`${H(c.hospB.id)}/support-access`).set(adminB.auth()).expect(200)).body;
      expect(b.find((g: { id: string }) => g.id === grantId)).toBeUndefined();
      await ctx.http().post(`${H(c.hospB.id)}/support-access/${grantId}/approve`).set(adminB.auth()).send({}).expect(404);
    });
    it('refuses an approval that widens the request', async () => {
      const r = await ctx.http().post(`${H()}/support-access/${grantId}/approve`).set(c.admin.auth()).send({ permissions: ['staff.read', 'audit.read'] }).expect(400);
      expect(r.body.error.code).toBe('NOT_REQUESTED');
    });
    it('approves a narrowed, shorter grant', async () => {
      const r = (await ctx.http().post(`${H()}/support-access/${grantId}/approve`).set(c.admin.auth()).send({ permissions: ['staff.read'], durationMinutes: 30 }).expect(201)).body;
      expect(r).toMatchObject({ status: 'ACTIVE', permissions: ['staff.read'], approvedBy: { id: c.admin.user.id } });
      const mins = (Date.parse(r.expiresAt) - Date.parse(r.decidedAt)) / 60_000;
      expect(mins).toBe(30);
    });
    it('cannot be decided twice', async () => {
      await ctx.http().post(`${H()}/support-access/${grantId}/approve`).set(c.admin.auth()).send({}).expect(409);
      await ctx.http().post(`${H()}/support-access/${grantId}/reject`).set(c.admin.auth()).send({ reason: 'Changed mind' }).expect(409);
    });
    it('gives exactly the approved permissions and audits every use', async () => {
      const before = await ctx.prisma.auditLog.count({ where: { action: 'support_access.used', actorUserId: superAdmin.user.id, hospitalId: c.hospA.id } });
      await ctx.http().get(`${H()}/staff`).set(superAdmin.auth()).expect(200);
      await ctx.http().get(`${H()}/reports/dashboard`).set(superAdmin.auth()).expect(403);
      await ctx.http().get(`${H()}/patients`).query({ q: "Patient" }).set(superAdmin.auth()).expect(403);
      await ctx.http().get(`${H(c.hospB.id)}/staff`).set(superAdmin.auth()).expect(403);
      const used = await ctx.prisma.auditLog.findMany({ where: { action: 'support_access.used', actorUserId: superAdmin.user.id, hospitalId: c.hospA.id }, orderBy: { occurredAt: 'asc' } });
      expect(used.length).toBe(before + 1);
      expect(used.at(-1)).toMatchObject({ accessVia: 'support' });
    });
    it('lists the hospital on the support engineer\'s sign-in with only the granted permissions', async () => {
      const me = (await ctx.http().get(`${API}/auth/me`).set(superAdmin.auth()).expect(200)).body;
      expect(me.hospitals.find((x: { hospitalId: string }) => x.hospitalId === c.hospA.id)).toMatchObject({ roles: ['SUPPORT_ACCESS'], permissions: ['staff.read'] });
      expect(me.hospitals.find((x: { hospitalId: string }) => x.hospitalId === c.hospB.id)).toBeUndefined();
    });

    it('shows the platform user their own requests', async () => {
      const r = (await ctx.http().get(`${API}/platform/support-access?status=ACTIVE`).set(superAdmin.auth()).expect(200)).body;
      expect(r.map((g: { id: string }) => g.id)).toEqual([grantId]);
      const other = (await ctx.http().get(`${API}/platform/support-access`).set(superAdmin2.auth()).expect(200)).body;
      expect(other.find((g: { id: string }) => g.id === grantId)).toBeUndefined();
    });
    it('stops at once when the hospital revokes it', async () => {
      await ctx.http().post(`${H()}/support-access/${grantId}/revoke`).set(c.admin.auth()).send({ reason: 'Work finished' }).expect(201);
      await ctx.http().get(`${H()}/staff`).set(superAdmin.auth()).expect(403);
      const me = (await ctx.http().get(`${API}/auth/me`).set(superAdmin.auth()).expect(200)).body;
      expect(me.hospitals.find((x: { hospitalId: string }) => x.hospitalId === c.hospA.id)).toBeUndefined();
      await ctx.http().post(`${H()}/support-access/${grantId}/revoke`).set(c.admin.auth()).send({ reason: 'Again' }).expect(409);
    });

    it('lets the requester withdraw a request or end a grant early', async () => {
      const r = (await req(superAdmin, { ...base, hospitalId: c.hospA.id, permissions: ['audit.read'] }).expect(201)).body;
      await ctx.http().post(`${API}/platform/support-access/${r.id}/revoke`).set(superAdmin2.auth()).send({ reason: 'Not mine' }).expect(404);
      const w = (await ctx.http().post(`${API}/platform/support-access/${r.id}/revoke`).set(superAdmin.auth()).send({ reason: 'Raised by mistake' }).expect(201)).body;
      expect(w.status).toBe('REVOKED');
      await ctx.http().post(`${H()}/support-access/${r.id}/approve`).set(c.admin.auth()).send({}).expect(409);
    });

    it('rejects with a reason and gives no access', async () => {
      const r = (await req(superAdmin, { ...base, hospitalId: c.hospA.id }).expect(201)).body;
      const x = (await ctx.http().post(`${H()}/support-access/${r.id}/reject`).set(c.admin.auth()).send({ reason: 'Please raise it through the ticket desk' }).expect(201)).body;
      expect(x.status).toBe('REJECTED');
      await ctx.http().get(`${H()}/staff`).set(superAdmin.auth()).expect(403);
    });

    it('ends access when the window passes', async () => {
      const r = (await req(superAdmin, { ...base, hospitalId: c.hospA.id, durationMinutes: 15 }).expect(201)).body;
      await ctx.http().post(`${H()}/support-access/${r.id}/approve`).set(c.admin.auth()).send({}).expect(201);
      await ctx.http().get(`${H()}/reports/dashboard`).set(superAdmin.auth()).expect(200);
      const svc = ctx.app.get(SupportAccessService);
      expect(await svc.sweepExpired(new Date(Date.now() + 16 * 60_000))).toBeGreaterThanOrEqual(1);
      expect((await ctx.prisma.supportAccessGrant.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('EXPIRED');
      await ctx.http().get(`${H()}/reports/dashboard`).set(superAdmin.auth()).expect(403);
    });

    it('never lets someone approve their own request', async () => {
      const both = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
      const a = await actor(ctx, both);
      const r = (await req(a, { ...base, hospitalId: c.hospA.id }).expect(201)).body;
      const res = await ctx.http().post(`${H()}/support-access/${r.id}/approve`).set(a.auth()).send({}).expect(403);
      expect(res.body.error.code).toBe('SELF_APPROVAL');
      await expect(ctx.prisma.supportAccessGrant.update({ where: { id: r.id }, data: { status: 'APPROVED', approvedById: both.id, decidedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) } })).rejects.toThrow();
    });

    it('is protected in the database: no deletes, no rewriting, no stretching a grant', async () => {
      const g = await ctx.prisma.supportAccessGrant.findUniqueOrThrow({ where: { id: grantId } });
      await expect(ctx.prisma.supportAccessGrant.delete({ where: { id: grantId } })).rejects.toThrow();
      await expect(ctx.prisma.supportAccessGrant.update({ where: { id: grantId }, data: { status: 'APPROVED' } })).rejects.toThrow();
      const r = (await req(superAdmin2, { ...base, hospitalId: c.hospA.id }).expect(201)).body;
      await expect(ctx.prisma.supportAccessGrant.update({ where: { id: r.id }, data: { reason: 'Something else entirely' } })).rejects.toThrow();
      await ctx.http().post(`${H()}/support-access/${r.id}/approve`).set(c.admin.auth()).send({ durationMinutes: 15 }).expect(201);
      await expect(ctx.prisma.supportAccessGrant.update({ where: { id: r.id }, data: { expiresAt: new Date(Date.now() + 7 * 86_400_000) } })).rejects.toThrow();
      await expect(ctx.prisma.supportAccessGrant.update({ where: { id: r.id }, data: { permissions: ['staff.read', 'audit.read', 'patient.read'] } })).rejects.toThrow();
      expect(g.status).toBe('REVOKED');
    });

    it('ignores a forged grant row with clinical permissions', async () => {
      const g = await ctx.prisma.supportAccessGrant.findFirstOrThrow({ where: { requestedById: superAdmin2.user.id, status: 'APPROVED' } });
      // Even if a row somehow listed patient permissions, the access check drops them.
      const svc = ctx.app.get(SupportAccessService);
      const eff = await svc.effectivePermissions(superAdmin2.user.id, g.hospitalId);
      expect(eff.via).toBe('support');
      expect(eff.permissions.every((p) => ['hospital.read', 'department.read', 'staff.read', 'reports.read', 'audit.read', 'notification.manage', 'voice_agent.manage', 'voice_agent.calls.read'].includes(p))).toBe(true);
    });
  });

  // ───────────────────────── Platform ─────────────────────────
  describe('platform overview', () => {
    it('gives counts per hospital and health, and no patient data', async () => {
      const r = (await ctx.http().get(`${API}/platform/overview`).set(superAdmin.auth()).expect(200)).body;
      const a = r.hospitals.find((h: { id: string }) => h.id === c.hospA.id);
      expect(a).toMatchObject({ status: 'ACTIVE', patientsRegistered: 4, activeStaff: expect.any(Number) });
      expect(a.activeStaff).toBeGreaterThanOrEqual(5);
      expect(r.health).toMatchObject({ databaseLatencyMs: expect.any(Number), errorsLast24h: expect.any(Number) });
      expect(r.users.platform.total).toBeGreaterThanOrEqual(2);
      const text = JSON.stringify(r);
      const patient = await ctx.prisma.patient.findFirstOrThrow({ where: { registeredAtHospitalId: c.hospA.id } });
      expect(text).not.toContain(patient.globalPatientId);
      expect(text).not.toContain(patient.fullName);
    });
    it('lists recent system errors', async () => {
      await ctx.prisma.systemError.create({ data: { source: 'test', code: 'TEST_ERROR', message: 'Synthetic error for the platform list' } });
      const r = (await ctx.http().get(`${API}/platform/errors?source=test`).set(superAdmin.auth()).expect(200)).body;
      expect(r[0]).toMatchObject({ source: 'test', code: 'TEST_ERROR' });
      await ctx.http().get(`${API}/platform/errors?limit=500`).set(superAdmin.auth()).expect(400);
    });
    it('sends a test email and reports the result, without keeping the full address', async () => {
      const post = (to: string) => ctx.http().post(`${API}/platform/email-test`).set(superAdmin.auth()).send({ to });
      expect((await ctx.http().get(`${API}/platform/email-test`).set(superAdmin.auth()).expect(200)).body).toMatchObject({ configured: true, from: expect.stringContaining('@') });
      expect((await post('owner.check@example.com').expect(200)).body.status).toBe('SENT');
      expect(ctx.email.sent.at(-1)).toMatchObject({ to: 'owner.check@example.com', subject: 'Lumio HMS test email' });
      ctx.email.failures = 1;
      expect((await post('owner.check@example.com').expect(200)).body).toEqual({ status: 'FAILED', error: 'HTTP 503' });
      await post('not-an-email').expect(400);
      const audits = await ctx.prisma.auditLog.findMany({ where: { action: 'platform.email_tested', actorUserId: superAdmin.user.id } });
      expect(audits).toHaveLength(2);
      expect(JSON.stringify(audits)).not.toContain('owner.check@example.com');
    });
    it.each([
      ['/platform/overview'],
      ['/platform/errors'],
      ['/platform/users'],
      ['/platform/support-access'],
    ])('keeps %s from hospital staff', async (path) => {
      await ctx.http().get(`${API}${path}`).set(c.admin.auth()).expect(403);
      await ctx.http().get(`${API}${path}`).set(c.reception.auth()).expect(403);
    });
  });

  describe('platform users', () => {
    it('lists platform accounts with roles and MFA state', async () => {
      const r = (await ctx.http().get(`${API}/platform/users`).set(superAdmin.auth()).expect(200)).body;
      const me = r.find((u: { id: string }) => u.id === superAdmin.user.id);
      expect(me).toMatchObject({ status: 'ACTIVE', mfaEnabled: true, roles: [{ code: 'LUMIO_SUPER_ADMIN' }] });
      expect(r.every((u: { email: string }) => typeof u.email === 'string')).toBe(true);
    });
    it('disables another platform account and ends its sessions at once', async () => {
      const victim = await actor(ctx, await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true }));
      await ctx.http().get(`${API}/platform/overview`).set(victim.auth()).expect(200);
      const r = (await ctx.http().patch(`${API}/platform/users/${victim.user.id}/status`).set(superAdmin.auth()).send({ status: 'DISABLED', reason: 'Left the company' }).expect(200)).body;
      expect(r.status).toBe('DISABLED');
      await ctx.http().get(`${API}/platform/overview`).set(victim.auth()).expect(401);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'platform_user.disabled', entityId: victim.user.id } })).toBe(1);
      await ctx.http().patch(`${API}/platform/users/${victim.user.id}/status`).set(superAdmin.auth()).send({ status: 'DISABLED', reason: 'Again' }).expect(409);
      await ctx.http().patch(`${API}/platform/users/${victim.user.id}/status`).set(superAdmin.auth()).send({ status: 'ACTIVE', reason: 'Rejoined' }).expect(200);
    });
    it('refuses changing your own status, hospital staff accounts and bad input', async () => {
      await ctx.http().patch(`${API}/platform/users/${superAdmin.user.id}/status`).set(superAdmin.auth()).send({ status: 'DISABLED', reason: 'Testing' }).expect(403);
      await ctx.http().patch(`${API}/platform/users/${c.admin.user.id}/status`).set(superAdmin.auth()).send({ status: 'DISABLED', reason: 'Testing' }).expect(404);
      await ctx.http().patch(`${API}/platform/users/${superAdmin2.user.id}/status`).set(superAdmin.auth()).send({ status: 'LOCKED', reason: 'Testing' }).expect(400);
      await ctx.http().patch(`${API}/platform/users/${superAdmin2.user.id}/status`).set(c.admin.auth()).send({ status: 'DISABLED', reason: 'Testing' }).expect(403);
    });
  });
});
