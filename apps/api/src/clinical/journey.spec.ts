import { journeyOf, type JourneyFacts } from './journey';

const t = (m: number) => new Date(Date.UTC(2026, 11, 23, 9, m));
const base: JourneyFacts = { visitStatus: 'OPEN', appointmentStatus: 'CHECKED_IN', hasConsultation: false, lab: [], radiology: [], prescriptions: [] };
const stage = (f: Partial<JourneyFacts>) => journeyOf({ ...base, ...f }).stage;

describe('patient journey stage', () => {
  it('starts waiting, then with the doctor', () => {
    expect(stage({})).toBe('WAITING');
    expect(stage({ hasConsultation: true })).toBe('WITH_DOCTOR');
    expect(stage({ appointmentStatus: 'IN_CONSULTATION' })).toBe('WITH_DOCTOR');
  });

  it('is at the tests until every live test and scan is verified', () => {
    const j = journeyOf({ ...base, hasConsultation: true, lab: [{ reviewedAt: null, items: [{ status: 'RELEASED', verifiedAt: t(1) }, { status: 'RESULTED', verifiedAt: null }, { status: 'CANCELLED', verifiedAt: null }] }], radiology: [{ status: 'REPORTED', verifiedAt: null, reviewedAt: null }] });
    expect(j).toEqual({ stage: 'AT_TESTS', testsOrdered: 3, testsDone: 1 });
  });

  it('comes back to the doctor when results are ready, until they are reviewed', () => {
    const items = [{ status: 'VERIFIED', verifiedAt: t(5) }];
    expect(stage({ hasConsultation: true, lab: [{ reviewedAt: null, items }] })).toBe('RESULTS_READY');
    expect(stage({ hasConsultation: true, lab: [{ reviewedAt: t(4), items }] })).toBe('RESULTS_READY');
    expect(stage({ hasConsultation: true, lab: [{ reviewedAt: t(6), items }] })).toBe('WITH_DOCTOR');
    expect(stage({ hasConsultation: true, radiology: [{ status: 'VERIFIED', verifiedAt: t(5), reviewedAt: null }] })).toBe('RESULTS_READY');
  });

  it('ignores cancelled orders', () => {
    expect(stage({ hasConsultation: true, lab: [{ reviewedAt: null, items: [{ status: 'CANCELLED', verifiedAt: null }] }], radiology: [{ status: 'CANCELLED', verifiedAt: null, reviewedAt: null }] })).toBe('WITH_DOCTOR');
  });

  it('goes to the pharmacy after the consultation, then is done', () => {
    const done = { visitStatus: 'COMPLETED', hasConsultation: true };
    expect(stage(done)).toBe('DONE');
    expect(stage({ ...done, prescriptions: [{ dispensation: null }] })).toBe('AT_PHARMACY');
    expect(stage({ ...done, prescriptions: [{ dispensation: { status: 'QUEUED' } }] })).toBe('AT_PHARMACY');
    expect(stage({ ...done, prescriptions: [{ dispensation: { status: 'READY' } }] })).toBe('MEDICINES_READY');
    expect(stage({ ...done, prescriptions: [{ dispensation: { status: 'DISPENSED' } }] })).toBe('DONE');
    expect(stage({ visitStatus: 'CANCELLED' })).toBe('CANCELLED');
  });
});
