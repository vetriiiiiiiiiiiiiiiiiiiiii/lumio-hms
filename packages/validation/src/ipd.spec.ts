import { administrationSchema, admissionQuerySchema, admissionRequestSchema, bedsCreateSchema, bedStatusSchema, dischargeSummarySchema, medicationOrderSchema, nursingNoteSchema, observationSchema, wardSchema, wardUpdateSchema } from './index';

const U = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
type S = { safeParse: (v: unknown) => { success: boolean } };
const ok = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('wards and beds', () => {
  it('defaults the ward type', () => expect(wardSchema.parse({ code: 'GW1', name: 'General', dailyRate: 1500 }).type).toBe('GENERAL'));
  it.each([
    [{ code: 'gw', name: 'General', dailyRate: 1 }],
    [{ code: 'GW', name: 'General', dailyRate: -1 }],
    [{ code: 'GW', name: 'General', dailyRate: 1, type: 'SUITE' }],
  ])('rejects %j', (v) => bad(wardSchema, v));
  it('ward update needs a change', () => { bad(wardUpdateSchema, {}); ok(wardUpdateSchema, { floor: null }); });
  it('beds are listed once each', () => { ok(bedsCreateSchema, { codes: ['A1', 'A2'] }); bad(bedsCreateSchema, { codes: ['A1', 'A1'] }); bad(bedsCreateSchema, { codes: [] }); });
  it('bed status cannot be set to occupied by hand', () => { ok(bedStatusSchema, { status: 'CLEANING' }); bad(bedStatusSchema, { status: 'OCCUPIED' }); });
});

describe('admissions', () => {
  it('needs a reason', () => { ok(admissionRequestSchema, { patientId: U, reason: 'Fever' }); bad(admissionRequestSchema, { patientId: U, reason: 'no' }); });
  it('list defaults to current', () => expect(admissionQuerySchema.parse({})).toMatchObject({ status: 'current', mine: false, limit: 100 }));
});

describe('nursing', () => {
  it.each([
    [{ pulse: 80 }, true],
    [{ note: 'Sleeping' }, true],
    [{}, false],
    [{ recordedAt: '2026-12-19T10:00:00+05:30' }, false],
    [{ systolic: 120 }, false],
    [{ systolic: 120, diastolic: 80 }, true],
    [{ spo2: 101 }, false],
    [{ temperatureC: 37.5 }, true],
    [{ temperatureC: 37.55 }, false],
    [{ painScore: 11 }, false],
    [{ consciousness: 'VOICE' }, true],
    [{ intakeMl: -1 }, false],
  ])('observation %j → %p', (v, valid) => expect(observationSchema.safeParse(v).success).toBe(valid));
  it('notes default to NOTE and need text', () => { expect(nursingNoteSchema.parse({ text: 'Comfortable' }).kind).toBe('NOTE'); bad(nursingNoteSchema, { text: 'ok' }); });
});

describe('medication', () => {
  const base = { medicineName: 'Ceftriaxone', dose: '1 g', route: 'IV', frequency: 'Daily' };
  it.each([
    [{ scheduleTimes: ['08:00'] }, true],
    [{ asNeeded: true }, true],
    [{}, false],
    [{ scheduleTimes: ['8:00'] }, false],
    [{ scheduleTimes: ['24:00'] }, false],
    [{ scheduleTimes: ['08:00', '08:00'] }, false],
    [{ scheduleTimes: ['23:59', '00:00'] }, true],
  ])('order %j → %p', (v, valid) => expect(medicationOrderSchema.safeParse({ ...base, ...v }).success).toBe(valid));
  it.each([
    [{ status: 'ADMINISTERED' }, true],
    [{ status: 'WITHHELD' }, false],
    [{ status: 'WITHHELD', reason: 'Nil by mouth' }, true],
    [{ status: 'MISSED', reason: 'no' }, false],
    [{ status: 'MISSED', reason: 'Asleep' }, true],
    [{ status: 'GIVEN' }, false],
  ])('administration %j → %p', (v, valid) => expect(administrationSchema.safeParse({ orderId: U, ...v }).success).toBe(valid));
});

describe('discharge summary', () => {
  it('needs diagnosis, course and condition', () => {
    ok(dischargeSummarySchema, { finalDiagnosis: 'Pneumonia', courseInHospital: 'Treated', conditionAtDischarge: 'Stable' });
    bad(dischargeSummarySchema, { finalDiagnosis: 'Pneumonia', courseInHospital: 'Treated' });
  });
});
