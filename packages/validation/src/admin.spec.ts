import {
  platformErrorsSchema,
  platformUserStatusSchema,
  reportRangeSchema,
  staffActivitySchema,
  supportAccessApproveSchema,
  supportAccessDecisionSchema,
  supportAccessListSchema,
  supportAccessRequestSchema,
  updateHospitalSettingsSchema,
} from './index';

const UUID = '6b1f1c3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f';

describe.each([
  ['reportRangeSchema', reportRangeSchema],
  ['staffActivitySchema', staffActivitySchema],
])('%s', (_n, schema) => {
  it.each([
    [{}],
    [{ from: '2026-01-01' }],
    [{ to: '2026-01-01' }],
    [{ from: '2026-01-01', to: '2026-01-01' }],
    [{ from: '2025-01-01', to: '2026-01-01' }],
    [{ from: '2024-01-01', to: '2024-12-31' }],
  ])('accepts %j', (v) => expect(schema.safeParse(v).success).toBe(true));
  it.each([
    [{ from: '2026-01-02', to: '2026-01-01' }],
    [{ from: '2024-01-01', to: '2025-01-02' }],
    [{ from: '01-01-2026' }],
    [{ to: '2026-13-01' }],
    [{ from: 'yesterday' }],
  ])('rejects %j', (v) => expect(schema.safeParse(v).success).toBe(false));
});

describe('reportRangeSchema department', () => {
  it('accepts a uuid and rejects anything else', () => {
    expect(reportRangeSchema.safeParse({ departmentId: UUID }).success).toBe(true);
    expect(reportRangeSchema.safeParse({ departmentId: 'cardiology' }).success).toBe(false);
  });
});

describe('updateHospitalSettingsSchema', () => {
  it.each([
    [{ name: 'Lumio Hospital' }],
    [{ phone: '+91 44 2345 6789' }],
    [{ email: 'Desk@Hospital.IN' }],
    [{ legalName: null }],
    [{ registrationNumber: 'TN-2026-1', documentFooter: 'Get well soon' }],
    [{ city: 'Chennai', state: 'Tamil Nadu', postalCode: '600001' }],
  ])('accepts %j', (v) => expect(updateHospitalSettingsSchema.safeParse(v).success).toBe(true));
  it.each([
    [{}],
    [{ status: 'SUSPENDED' }],
    [{ name: 'X' }],
    [{ email: 'nope' }],
    [{ phone: 'call me' }],
    [{ postalCode: '1234567890123' }],
    [{ documentFooter: 'x'.repeat(301) }],
  ])('rejects %j', (v) => expect(updateHospitalSettingsSchema.safeParse(v).success).toBe(false));
  it('lowercases email and treats empty text as no change', () => {
    expect(updateHospitalSettingsSchema.parse({ email: 'Desk@Hospital.IN', city: '' })).toEqual({ email: 'desk@hospital.in', city: undefined });
  });
});

describe('supportAccessRequestSchema', () => {
  const ok = { hospitalId: UUID, reason: 'Investigating missing staff roles', permissions: ['staff.read'], durationMinutes: 60 };
  it('accepts a normal request', () => expect(supportAccessRequestSchema.safeParse(ok).success).toBe(true));
  it.each([
    ['no hospital', { hospitalId: undefined }],
    ['a bad hospital id', { hospitalId: 'A' }],
    ['a short reason', { reason: 'help me' }],
    ['no permissions', { permissions: [] }],
    ['21 permissions', { permissions: Array.from({ length: 21 }, (_, i) => `perm.${i}x`) }],
    ['14 minutes', { durationMinutes: 14 }],
    ['481 minutes', { durationMinutes: 481 }],
    ['fractional minutes', { durationMinutes: 30.5 }],
  ])('rejects %s', (_l, over) => expect(supportAccessRequestSchema.safeParse({ ...ok, ...over }).success).toBe(false));
  it.each([15, 60, 480])('accepts %i minutes', (m) => expect(supportAccessRequestSchema.safeParse({ ...ok, durationMinutes: m }).success).toBe(true));
});

describe('support decisions and lists', () => {
  it('approve may narrow or keep the request', () => {
    expect(supportAccessApproveSchema.safeParse({}).success).toBe(true);
    expect(supportAccessApproveSchema.safeParse({ permissions: ['staff.read'], durationMinutes: 15 }).success).toBe(true);
    expect(supportAccessApproveSchema.safeParse({ permissions: [] }).success).toBe(false);
    expect(supportAccessApproveSchema.safeParse({ durationMinutes: 600 }).success).toBe(false);
  });
  it('a decision needs a reason', () => {
    expect(supportAccessDecisionSchema.safeParse({ reason: 'Done' }).success).toBe(true);
    expect(supportAccessDecisionSchema.safeParse({ reason: 'ok' }).success).toBe(false);
    expect(supportAccessDecisionSchema.safeParse({}).success).toBe(false);
  });
  it.each(['REQUESTED', 'APPROVED', 'REJECTED', 'REVOKED', 'EXPIRED', 'ACTIVE'])('lists by %s', (s) => expect(supportAccessListSchema.safeParse({ status: s }).success).toBe(true));
  it('rejects an unknown status', () => expect(supportAccessListSchema.safeParse({ status: 'OPEN' }).success).toBe(false));
});

describe('platform schemas', () => {
  it('error list limit defaults to 50 and is capped', () => {
    expect(platformErrorsSchema.parse({})).toEqual({ limit: 50 });
    expect(platformErrorsSchema.parse({ limit: '10', source: 'api' })).toEqual({ limit: 10, source: 'api' });
    expect(platformErrorsSchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(platformErrorsSchema.safeParse({ limit: 0 }).success).toBe(false);
  });
  it('user status is ACTIVE or DISABLED with a reason', () => {
    expect(platformUserStatusSchema.safeParse({ status: 'DISABLED', reason: 'Left' }).success).toBe(true);
    expect(platformUserStatusSchema.safeParse({ status: 'PENDING', reason: 'Left' }).success).toBe(false);
    expect(platformUserStatusSchema.safeParse({ status: 'ACTIVE' }).success).toBe(false);
  });
});
