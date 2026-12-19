import {
  allergySchema,
  consultationAmendSchema,
  consultationDraftSchema,
  diagnosisSchema,
  diagnosisUpdateSchema,
  followUpSchema,
  icd10Schema,
  medicalHistorySchema,
  prescriptionDraftSchema,
  prescriptionFinalizeSchema,
  recordStatusSchema,
  referralSchema,
  timelineQuerySchema,
  vitalSchema,
} from './index';

const U = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('icd10Schema', () => {
  it.each(['I10', 'E11.9', 'J20.9', 's72.001a', 'G44.2', 'Z00'])('accepts %s', (c) => ok(icd10Schema, c));
  it.each(['1234', 'I1', 'II10', 'E11.', 'E11.12345', 'hypertension', ''])('rejects %p', (c) => bad(icd10Schema, c));
  it('upper-cases', () => expect(icd10Schema.parse(' e11.9 ')).toBe('E11.9'));
});

describe('consultation schemas', () => {
  it('draft needs at least one field', () => {
    bad(consultationDraftSchema, {});
    ok(consultationDraftSchema, { chiefComplaint: 'Fever' });
    ok(consultationDraftSchema, { releasedToPatient: false });
  });
  it('draft turns blank text into null', () => {
    expect(consultationDraftSchema.parse({ plan: '   ' }).plan).toBeNull();
  });
  it('amend needs a reason and a change', () => {
    bad(consultationAmendSchema, { reason: 'Typo fix here' });
    bad(consultationAmendSchema, { plan: 'x', reason: 'ab' });
    ok(consultationAmendSchema, { plan: 'x', reason: 'Typo fix here' });
  });
});

describe('vitalSchema', () => {
  it('accepts a normal set', () => ok(vitalSchema, { temperatureC: 37, pulseBpm: 72, systolicMmHg: 120, diastolicMmHg: 80, spo2Percent: 98 }));
  it.each([
    { systolicMmHg: 120 },
    { diastolicMmHg: 80 },
    { systolicMmHg: 80, diastolicMmHg: 80 },
    { temperatureC: 24 },
    { temperatureC: 46 },
    { pulseBpm: 19 },
    { respiratoryRate: 81 },
    { spo2Percent: 39 },
    { weightKg: 0.1 },
    { heightCm: 300 },
    { bloodGlucoseMgDl: 5 },
    { painScore: -1 },
    { pulseBpm: 72.5 },
    { notes: 'no readings' },
    {},
  ])('rejects %j', (v) => bad(vitalSchema, v));
  it('accepts a single reading', () => ok(vitalSchema, { weightKg: 3.2 }));
});

describe('diagnosis schemas', () => {
  it('defaults type and primary', () => expect(diagnosisSchema.parse({ description: 'Asthma' })).toMatchObject({ type: 'PROVISIONAL', isPrimary: false }));
  it('needs a description', () => bad(diagnosisSchema, { icdCode: 'J45' }));
  it('entered-in-error needs a reason', () => {
    bad(diagnosisUpdateSchema, { status: 'ENTERED_IN_ERROR' });
    ok(diagnosisUpdateSchema, { status: 'ENTERED_IN_ERROR', statusReason: 'Wrong patient' });
  });
  it('update needs something', () => bad(diagnosisUpdateSchema, {}));
});

describe('allergy, history and status schemas', () => {
  it('allergy needs allergen and category; severity defaults to UNKNOWN', () => {
    expect(allergySchema.parse({ allergen: 'Penicillin', category: 'DRUG' }).severity).toBe('UNKNOWN');
    bad(allergySchema, { allergen: 'Penicillin' });
    bad(allergySchema, { allergen: 'P', category: 'DRUG' });
  });
  it('history types', () => {
    for (const t of ['CONDITION', 'SURGERY', 'FAMILY', 'SOCIAL', 'MEDICATION']) ok(medicalHistorySchema, { type: t, description: 'Something' });
    bad(medicalHistorySchema, { type: 'OTHER', description: 'Something' });
  });
  it('status change to entered-in-error needs a reason', () => {
    bad(recordStatusSchema, { status: 'ENTERED_IN_ERROR' });
    ok(recordStatusSchema, { status: 'ENTERED_IN_ERROR', reason: 'Duplicate entry' });
    ok(recordStatusSchema, { status: 'INACTIVE' });
  });
});

describe('prescription schemas', () => {
  const item = { medicineName: 'Paracetamol', dose: '1 tablet', route: 'Oral', frequency: 'TDS' };
  it('accepts a minimal item and defaults timing', () => expect(prescriptionDraftSchema.parse({ items: [item] }).items[0]!.timing).toBe('ANY'));
  it('needs at least one item and at most 50', () => {
    bad(prescriptionDraftSchema, { items: [] });
    bad(prescriptionDraftSchema, { items: Array.from({ length: 51 }, () => item) });
  });
  it.each(['medicineName', 'dose', 'route', 'frequency'])('item needs %s', (k) => bad(prescriptionDraftSchema, { items: [{ ...item, [k]: undefined }] }));
  it('override reason must be meaningful', () => {
    ok(prescriptionFinalizeSchema, {});
    bad(prescriptionFinalizeSchema, { overrideAllergyReason: 'ok' });
    ok(prescriptionFinalizeSchema, { overrideAllergyReason: 'Tolerated before under supervision' });
  });
});

describe('care plan and timeline schemas', () => {
  it('follow-up needs a date', () => {
    bad(followUpSchema, {});
    ok(followUpSchema, { recommendedDate: '2027-01-15' });
  });
  it('referral needs a target', () => {
    bad(referralSchema, { reason: 'Review please' });
    ok(referralSchema, { toDepartmentId: U, reason: 'Review please' });
    ok(referralSchema, { externalFacility: 'Elsewhere', reason: 'Review please' });
  });
  it('timeline parses kinds and flags', () => {
    const q = timelineQuerySchema.parse({ kinds: 'vital, diagnosis', allHospitals: 'true' });
    expect(q).toMatchObject({ kinds: ['vital', 'diagnosis'], allHospitals: true, limit: 200 });
    bad(timelineQuerySchema, { kinds: 'vital,nonsense' });
    bad(timelineQuerySchema, { limit: '501' });
    expect(timelineQuerySchema.parse({}).allHospitals).toBe(false);
  });
});
