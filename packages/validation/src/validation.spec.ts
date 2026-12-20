import { loginSchema, patientRegistrationSchema, createStaffSchema, recoveryCodeSchema, mfaLoginSchema, mfaResetSchema, mfaRecoveryRegenerateSchema } from './index';

describe('validation schemas', () => {
  it('normalizes login email', () => {
    expect(loginSchema.parse({ email: ' A@B.COM ', password: 'x' }).email).toBe('a@b.com');
  });
  it('rejects short passwords and missing consent at registration', () => {
    const base = { fullName: 'Asha', email: 'a@b.com', phone: '9876543210', dateOfBirth: '1990-01-01', password: 'short', acceptTerms: true };
    expect(patientRegistrationSchema.safeParse(base).success).toBe(false);
    expect(patientRegistrationSchema.safeParse({ ...base, password: 'a-long-enough-pass', acceptTerms: false }).success).toBe(false);
    expect(patientRegistrationSchema.safeParse({ ...base, password: 'a-long-enough-pass' }).success).toBe(true);
  });
  it('requires at least one role for staff', () => {
    expect(createStaffSchema.safeParse({ fullName: 'X', email: 'x@y.com', roleCodes: [] }).success).toBe(false);
  });
});

describe('two-factor recovery', () => {
  const ct = 'x'.repeat(30);
  it.each([['abcde-12345', 'abcde12345'], ['ABCDE 12345', 'abcde12345'], ['  abcde12345 ', 'abcde12345']])('normalises %j', (raw, out) => {
    expect(recoveryCodeSchema.parse(raw)).toBe(out);
  });
  it.each(['abcde-1234', 'abcde-123456', 'abcde-1234i', 'abcde-1234l', 'abcde-1234o', 'abcde-1234u', '', 'abcde_12345'])('rejects %j', (raw) => {
    expect(recoveryCodeSchema.safeParse(raw).success).toBe(false);
  });
  it('sign-in takes a code or a recovery code, not both or neither', () => {
    expect(mfaLoginSchema.safeParse({ challengeToken: ct, code: '123456' }).success).toBe(true);
    expect(mfaLoginSchema.safeParse({ challengeToken: ct, recoveryCode: 'abcde-12345' }).success).toBe(true);
    expect(mfaLoginSchema.safeParse({ challengeToken: ct, code: '123456', recoveryCode: 'abcde-12345' }).success).toBe(false);
    expect(mfaLoginSchema.safeParse({ challengeToken: ct }).success).toBe(false);
  });
  it('a reset needs a real reason', () => {
    expect(mfaResetSchema.safeParse({ reason: 'lost' }).success).toBe(false);
    expect(mfaResetSchema.parse({ reason: '  Phone stolen, verified by call  ' }).reason).toBe('Phone stolen, verified by call');
  });
  it('new recovery codes need an authenticator code', () => {
    expect(mfaRecoveryRegenerateSchema.safeParse({ code: '12345' }).success).toBe(false);
    expect(mfaRecoveryRegenerateSchema.safeParse({ code: '123456' }).success).toBe(true);
  });
});
