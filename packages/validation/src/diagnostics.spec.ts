import {
  catalogueCodeSchema,
  collectSampleSchema,
  labOrderSchema,
  labPackageSchema,
  labParameterSchema,
  labResultEntrySchema,
  labTestSchema,
  labTestUpdateSchema,
  labWorklistQuerySchema,
  radiologyOrderSchema,
  radiologyReportSchema,
  radiologyScheduleSchema,
  radiologyServiceSchema,
  referenceRangeSchema,
  timelineQuerySchema,
} from './index';

const U = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
const V = '7f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e02';
type S = { safeParse: (v: unknown) => { success: boolean } };
const ok = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: S, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('catalogueCodeSchema', () => {
  it.each(['K', 'CBC', 'XR-CHEST', 'HB_A1C', 'T3'])('accepts %s', (c) => ok(catalogueCodeSchema, c));
  it.each(['', 'cbc', 'X RAY', 'A'.repeat(21), 'K+'])('rejects %p', (c) => bad(catalogueCodeSchema, c));
});

describe('referenceRangeSchema', () => {
  it.each([
    {},
    { low: 1, high: 2 },
    { sex: 'MALE', low: 13, high: 17, criticalLow: 7, criticalHigh: 20 },
    { ageMinYears: 0, ageMaxYears: 12, text: 'Negative' },
    { high: 200 },
  ])('accepts %j', (r) => ok(referenceRangeSchema, r));
  it.each([
    { low: 3, high: 2 },
    { low: 5, criticalLow: 6 },
    { high: 5, criticalHigh: 4 },
    { ageMinYears: 10, ageMaxYears: 10 },
    { ageMinYears: -1 },
    { sex: 'UNKNOWN' },
  ])('rejects %j', (r) => bad(referenceRangeSchema, r));
});

describe('labParameterSchema', () => {
  it('defaults to a numeric parameter with one decimal', () => expect(labParameterSchema.parse({ code: 'HB', name: 'Haemoglobin' })).toMatchObject({ valueType: 'NUMERIC', decimals: 1, options: [], ranges: [] }));
  it('needs options for an option parameter, and only then', () => {
    bad(labParameterSchema, { code: 'P', name: 'Protein', valueType: 'OPTION' });
    bad(labParameterSchema, { code: 'P', name: 'Protein', options: ['Nil'] });
    ok(labParameterSchema, { code: 'P', name: 'Protein', valueType: 'OPTION', options: ['Nil', '1+'], normalOptions: ['Nil'] });
  });
  it('keeps normal options within the options', () => bad(labParameterSchema, { code: 'P', name: 'Protein', valueType: 'OPTION', options: ['Nil'], normalOptions: ['None'] }));
  it('allows text ranges on text parameters but not numeric limits', () => {
    ok(labParameterSchema, { code: 'C', name: 'Colour', valueType: 'TEXT', ranges: [{ text: 'Pale yellow' }] });
    bad(labParameterSchema, { code: 'C', name: 'Colour', valueType: 'TEXT', ranges: [{ low: 1 }] });
  });
  it('limits decimals to 0–4', () => {
    bad(labParameterSchema, { code: 'A', name: 'A', decimals: 5 });
    ok(labParameterSchema, { code: 'A', name: 'A', decimals: 0 });
  });
});

describe('labTestSchema', () => {
  const base = { code: 'CBC', name: 'Complete blood count', category: 'Haematology', specimenType: 'EDTA blood', price: 350, parameters: [{ code: 'HB', name: 'Haemoglobin' }] };
  it('accepts a test and defaults the turnaround', () => expect(labTestSchema.parse(base).turnaroundHours).toBe(24));
  it.each([
    ['no parameters', { ...base, parameters: [] }],
    ['duplicate parameter codes', { ...base, parameters: [{ code: 'A', name: 'A' }, { code: 'A', name: 'B' }] }],
    ['a negative price', { ...base, price: -1 }],
    ['fractions of a paisa', { ...base, price: 1.005 }],
    ['a zero turnaround', { ...base, turnaroundHours: 0 }],
    ['a one-letter name', { ...base, name: 'X' }],
  ])('rejects %s', (_l, v) => bad(labTestSchema, v));
  it('coerces a numeric-string price', () => expect(labTestSchema.parse({ ...base, price: '120.50' }).price).toBe(120.5));
  it('update needs something and keeps parameter codes unique', () => {
    bad(labTestUpdateSchema, {});
    ok(labTestUpdateSchema, { isActive: false });
    bad(labTestUpdateSchema, { parameters: [{ code: 'A', name: 'A' }, { code: 'A', name: 'B' }] });
  });
});

describe('labPackageSchema', () => {
  it('needs at least two tests', () => {
    bad(labPackageSchema, { code: 'P', name: 'Pack', price: 1, testIds: [U] });
    ok(labPackageSchema, { code: 'P', name: 'Pack', price: 1, testIds: [U, V] });
  });
});

describe('lab order and workflow schemas', () => {
  it('needs a test or a package', () => {
    bad(labOrderSchema, {});
    expect(labOrderSchema.parse({ testIds: [U] })).toMatchObject({ priority: 'ROUTINE', packageIds: [] });
    ok(labOrderSchema, { packageIds: [U], priority: 'STAT' });
    bad(labOrderSchema, { testIds: [U], priority: 'ASAP' });
  });
  it('defaults the worklist stage', () => expect(labWorklistQuerySchema.parse({}).stage).toBe('all'));
  it('rejects an unknown stage', () => bad(labWorklistQuerySchema, { stage: 'archive' }));
  it('collect needs items and a specimen', () => {
    bad(collectSampleSchema, { itemIds: [], specimenType: 'Serum' });
    bad(collectSampleSchema, { itemIds: [U], specimenType: '' });
    ok(collectSampleSchema, { itemIds: [U], specimenType: 'Serum' });
  });
  it('result entry needs values and defaults to a draft save', () => {
    bad(labResultEntrySchema, { results: [] });
    bad(labResultEntrySchema, { results: [{ parameterId: U, value: '   ' }] });
    expect(labResultEntrySchema.parse({ results: [{ parameterId: U, value: '13' }] }).submit).toBe(false);
  });
});

describe('radiology schemas', () => {
  it('service defaults the duration and checks the modality', () => {
    expect(radiologyServiceSchema.parse({ code: 'XR', name: 'X-ray chest', modality: 'XRAY', price: 400 }).durationMinutes).toBe(15);
    bad(radiologyServiceSchema, { code: 'XR', name: 'X-ray chest', modality: 'PET', price: 400 });
    bad(radiologyServiceSchema, { code: 'XR', name: 'X-ray chest', modality: 'XRAY', price: 400, durationMinutes: 600 });
  });
  it('order needs a clinical indication', () => {
    bad(radiologyOrderSchema, { serviceIds: [U] });
    bad(radiologyOrderSchema, { serviceIds: [], clinicalIndication: 'Cough' });
    ok(radiologyOrderSchema, { serviceIds: [U], clinicalIndication: 'Cough' });
  });
  it('schedule needs an ISO time with an offset', () => {
    ok(radiologyScheduleSchema, { scheduledAt: '2027-01-01T10:00:00+05:30' });
    bad(radiologyScheduleSchema, { scheduledAt: '2027-01-01 10:00' });
  });
  it('report needs an impression to submit', () => {
    ok(radiologyReportSchema, { findings: 'Clear' });
    bad(radiologyReportSchema, { findings: 'Clear', submit: true });
    ok(radiologyReportSchema, { impression: 'Normal', submit: true });
  });
});

describe('timeline kinds include diagnostics', () => {
  it('accepts lab and radiology', () => expect(timelineQuerySchema.parse({ kinds: 'lab,radiology' }).kinds).toEqual(['lab', 'radiology']));
});
