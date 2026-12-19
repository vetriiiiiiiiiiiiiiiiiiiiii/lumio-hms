import {
  appointmentListSchema,
  availabilityExceptionSchema,
  cancelSchema,
  clockTimeSchema,
  doctorProfileSchema,
  doctorScheduleSchema,
  mergeDecisionSchema,
  mergeRequestSchema,
  patientSearchSchema,
  patientUpdateSchema,
  portalHoldSchema,
  rescheduleSchema,
  staffBookingSchema,
  staffPatientRegistrationSchema,
  statusChangeSchema,
} from './index';

const U1 = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
const U2 = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e02';
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('clockTimeSchema', () => {
  it.each([
    ['00:00', 0],
    ['09:00', 540],
    ['09:30', 570],
    ['13:45', 825],
    ['23:59', 1439],
    ['24:00', 1440],
  ])('parses %s as %i minutes', (v, m) => expect(clockTimeSchema.parse(v)).toBe(m));
  it.each(['9:00', '25:00', '24:01', '12:60', '1200', '', 'ab:cd', '12:5'])('rejects %p', (v) => bad(clockTimeSchema, v));
});

describe('staffPatientRegistrationSchema', () => {
  const base = { fullName: 'Kavitha Ramesh', dateOfBirth: '1985-06-14', phone: '9840011223', consentConfirmed: true };
  it('accepts the minimum details and defaults source to RECEPTION', () => {
    const r = staffPatientRegistrationSchema.parse(base);
    expect(r.source).toBe('RECEPTION');
    expect(r.acknowledgePossibleDuplicates).toBe(false);
  });
  it('requires consent confirmation', () => {
    bad(staffPatientRegistrationSchema, { ...base, consentConfirmed: false });
    bad(staffPatientRegistrationSchema, { ...base, consentConfirmed: undefined });
  });
  it.each(['fullName', 'dateOfBirth', 'phone'])('requires %s', (k) => bad(staffPatientRegistrationSchema, { ...base, [k]: undefined }));
  it('accepts PHONE as a source and rejects WEB', () => {
    ok(staffPatientRegistrationSchema, { ...base, source: 'PHONE' });
    bad(staffPatientRegistrationSchema, { ...base, source: 'WEB' });
  });
  it('turns blank optional text into undefined', () => {
    const r = staffPatientRegistrationSchema.parse({ ...base, city: '   ', addressLine1: '' });
    expect(r.city).toBeUndefined();
    expect(r.addressLine1).toBeUndefined();
  });
  it.each(['FEMALE', 'MALE', 'OTHER', 'UNDISCLOSED'])('accepts gender %s', (g) => ok(staffPatientRegistrationSchema, { ...base, gender: g }));
  it('rejects an unknown gender and an invalid email', () => {
    bad(staffPatientRegistrationSchema, { ...base, gender: 'X' });
    bad(staffPatientRegistrationSchema, { ...base, email: 'not-an-email' });
  });
  it('rejects a future date of birth', () => bad(staffPatientRegistrationSchema, { ...base, dateOfBirth: '2999-01-01' }));
  it('only allows en or ta as preferred language', () => {
    ok(staffPatientRegistrationSchema, { ...base, preferredLanguage: 'ta' });
    bad(staffPatientRegistrationSchema, { ...base, preferredLanguage: 'fr' });
  });
});

describe('patientUpdateSchema', () => {
  it('requires a reason and at least one change', () => {
    bad(patientUpdateSchema, { fullName: 'A B' });
    bad(patientUpdateSchema, { reason: 'Spelling fix' });
    ok(patientUpdateSchema, { fullName: 'Asha Devi', reason: 'Spelling fix' });
  });
  it('allows clearing optional fields with null', () => ok(patientUpdateSchema, { city: null, reason: 'Moved away' }));
  it('rejects a too-short reason', () => bad(patientUpdateSchema, { city: 'Madurai', reason: 'x' }));
});

describe('patientSearchSchema', () => {
  it('needs at least 2 characters', () => {
    bad(patientSearchSchema, { q: 'a' });
    bad(patientSearchSchema, { q: '  a ' });
    ok(patientSearchSchema, { q: 'as' });
  });
  it('caps page size at 50 and coerces numbers', () => {
    expect(patientSearchSchema.parse({ q: 'asha', page: '2', pageSize: '10' })).toMatchObject({ page: 2, pageSize: 10 });
    bad(patientSearchSchema, { q: 'asha', pageSize: 51 });
  });
});

describe('merge schemas', () => {
  it('needs two different patients and a reason of 10+ characters', () => {
    ok(mergeRequestSchema, { survivingPatientId: U1, mergedPatientId: U2, reason: 'Registered twice by mistake' });
    bad(mergeRequestSchema, { survivingPatientId: U1, mergedPatientId: U1, reason: 'Registered twice by mistake' });
    bad(mergeRequestSchema, { survivingPatientId: U1, mergedPatientId: U2, reason: 'dup' });
    bad(mergeRequestSchema, { survivingPatientId: 'x', mergedPatientId: U2, reason: 'Registered twice by mistake' });
  });
  it.each(['APPROVE', 'REJECT'])('accepts decision %s', (d) => ok(mergeDecisionSchema, { decision: d }));
  it('rejects other decisions', () => bad(mergeDecisionSchema, { decision: 'MAYBE' }));
});

describe('doctorProfileSchema', () => {
  it('needs a specialization and defaults to accepting appointments', () => {
    expect(doctorProfileSchema.parse({ specialization: 'Cardiology' }).isAcceptingAppointments).toBe(true);
    bad(doctorProfileSchema, {});
    bad(doctorProfileSchema, { specialization: 'C' });
  });
  it('coerces the fee and rejects negatives', () => {
    expect(doctorProfileSchema.parse({ specialization: 'ENT', consultationFee: '500' }).consultationFee).toBe(500);
    bad(doctorProfileSchema, { specialization: 'ENT', consultationFee: -1 });
  });
});

describe('doctorScheduleSchema', () => {
  const base = { departmentId: U1, daysOfWeek: [1, 2, 3], startTime: '09:00', endTime: '13:00', slotMinutes: 15, validFrom: '2026-01-01' };
  it('accepts a normal session and converts times to minutes', () => {
    const r = doctorScheduleSchema.parse(base);
    expect(r).toMatchObject({ startTime: 540, endTime: 780, capacity: 1 });
  });
  it('rejects an end before the start', () => bad(doctorScheduleSchema, { ...base, startTime: '13:00', endTime: '09:00' }));
  it('rejects equal start and end', () => bad(doctorScheduleSchema, { ...base, endTime: '09:00' }));
  it('rejects a session shorter than one slot', () => bad(doctorScheduleSchema, { ...base, endTime: '09:10' }));
  it('rejects repeated days, empty days and day 7', () => {
    bad(doctorScheduleSchema, { ...base, daysOfWeek: [1, 1] });
    bad(doctorScheduleSchema, { ...base, daysOfWeek: [] });
    bad(doctorScheduleSchema, { ...base, daysOfWeek: [7] });
  });
  it('rejects validTo before validFrom', () => bad(doctorScheduleSchema, { ...base, validTo: '2025-12-31' }));
  it.each([4, 241, 0])('rejects slot length %i', (n) => bad(doctorScheduleSchema, { ...base, slotMinutes: n }));
  it.each([0, 101])('rejects capacity %i', (n) => bad(doctorScheduleSchema, { ...base, capacity: n }));
  it('allows a session ending at midnight', () => ok(doctorScheduleSchema, { ...base, startTime: '20:00', endTime: '24:00' }));
});

describe('availabilityExceptionSchema', () => {
  it('accepts whole-day leave', () => ok(availabilityExceptionSchema, { type: 'UNAVAILABLE', date: '2026-12-25' }));
  it('accepts part-day leave with both times', () => ok(availabilityExceptionSchema, { type: 'UNAVAILABLE', date: '2026-12-25', startTime: '09:00', endTime: '11:00' }));
  it('rejects part-day leave with one time', () => bad(availabilityExceptionSchema, { type: 'UNAVAILABLE', date: '2026-12-25', startTime: '09:00' }));
  it('rejects reversed leave times', () => bad(availabilityExceptionSchema, { type: 'UNAVAILABLE', date: '2026-12-25', startTime: '11:00', endTime: '09:00' }));
  it('needs department, times and slot length for extra hours', () => {
    ok(availabilityExceptionSchema, { type: 'EXTRA_HOURS', date: '2026-12-27', departmentId: U1, startTime: '10:00', endTime: '12:00', slotMinutes: 20 });
    bad(availabilityExceptionSchema, { type: 'EXTRA_HOURS', date: '2026-12-27', startTime: '10:00', endTime: '12:00', slotMinutes: 20 });
    bad(availabilityExceptionSchema, { type: 'EXTRA_HOURS', date: '2026-12-27', departmentId: U1, startTime: '10:00', endTime: '12:00' });
  });
  it('rejects unknown types', () => bad(availabilityExceptionSchema, { type: 'HOLIDAY', date: '2026-12-25' }));
});

describe('staffBookingSchema', () => {
  const slot = '2026-12-21T05:00:00.000Z';
  it('needs a slot unless it is a walk-in', () => {
    ok(staffBookingSchema, { patientId: U1, doctorStaffId: U2, startAt: slot, source: 'PHONE' });
    bad(staffBookingSchema, { patientId: U1, doctorStaffId: U2, source: 'PHONE' });
    bad(staffBookingSchema, { patientId: U1, doctorStaffId: U2, source: 'STAFF' });
  });
  it('needs a department for a walk-in without a slot', () => {
    bad(staffBookingSchema, { patientId: U1, doctorStaffId: U2, source: 'WALK_IN' });
    ok(staffBookingSchema, { patientId: U1, doctorStaffId: U2, departmentId: U1, source: 'WALK_IN' });
  });
  it.each(['WEB', 'AI_CALL'])('does not let staff book as %s', (src) => bad(staffBookingSchema, { patientId: U1, doctorStaffId: U2, startAt: slot, source: src }));
  it('accepts offsets and rejects plain dates', () => {
    ok(staffBookingSchema, { patientId: U1, doctorStaffId: U2, startAt: '2026-12-21T10:30:00+05:30', source: 'STAFF' });
    bad(staffBookingSchema, { patientId: U1, doctorStaffId: U2, startAt: '2026-12-21', source: 'STAFF' });
  });
});

describe('appointment action schemas', () => {
  it('reschedule needs a datetime', () => {
    ok(rescheduleSchema, { startAt: '2026-12-21T05:00:00Z' });
    bad(rescheduleSchema, {});
  });
  it('cancel needs a reason of 3+ characters', () => {
    ok(cancelSchema, { reason: 'Unwell' });
    bad(cancelSchema, { reason: 'no' });
    bad(cancelSchema, {});
  });
  it.each(['IN_CONSULTATION', 'COMPLETED', 'NO_SHOW'])('allows status %s', (s) => ok(statusChangeSchema, { status: s }));
  it.each(['CONFIRMED', 'CANCELLED', 'CHECKED_IN', 'RESCHEDULED'])('blocks status %s through the status endpoint', (s) => bad(statusChangeSchema, { status: s }));
  it('defaults the list to today and caps page size', () => {
    expect(appointmentListSchema.parse({}).tab).toBe('today');
    bad(appointmentListSchema, { tab: 'tomorrow' });
    bad(appointmentListSchema, { pageSize: 101 });
  });
  it('portal holds need hospital, doctor and time; rescheduleOf is optional', () => {
    ok(portalHoldSchema, { hospitalId: U1, doctorStaffId: U2, startAt: '2026-12-21T05:00:00Z' });
    ok(portalHoldSchema, { hospitalId: U1, doctorStaffId: U2, startAt: '2026-12-21T05:00:00Z', rescheduleOf: U1 });
    bad(portalHoldSchema, { hospitalId: U1, startAt: '2026-12-21T05:00:00Z' });
    bad(portalHoldSchema, { hospitalId: U1, doctorStaffId: U2, startAt: '2026-12-21T05:00:00Z', rescheduleOf: 'abc' });
  });
});

describe('birthDateSchema', () => {
  it('is used for every registration path', () => {
    const base = { fullName: 'Asha Devi', dateOfBirth: '1900-01-01', phone: '9840011223', consentConfirmed: true };
    bad(staffPatientRegistrationSchema, { ...base, dateOfBirth: '1850-01-01' });
    ok(staffPatientRegistrationSchema, { ...base, dateOfBirth: new Date().toISOString().slice(0, 10) });
    bad(patientUpdateSchema, { dateOfBirth: '2999-01-01', reason: 'Fix DOB' });
  });
});
