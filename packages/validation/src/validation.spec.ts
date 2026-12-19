import { loginSchema, patientRegistrationSchema, createStaffSchema } from './index';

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
