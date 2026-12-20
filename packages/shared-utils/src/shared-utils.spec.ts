import { formatReadableId, parseReadableId, normalizePhone, normalizeEmail, maskEmail, maskPhone } from './index';

describe('readable ids', () => {
  it('formats and parses', () => {
    expect(formatReadableId('PATIENT', 1)).toBe('LUM-P-000001');
    expect(formatReadableId('VISIT', 1234567n)).toBe('LUM-V-1234567');
    expect(parseReadableId('lum-p-000042')).toEqual({ kind: 'PATIENT', value: 42n });
    expect(parseReadableId('LUM-X-000001')).toBeNull();
    expect(() => formatReadableId('PATIENT', 0)).toThrow();
  });
});

describe('normalizers', () => {
  it('normalizes phones', () => {
    expect(normalizePhone('98765 43210')).toBe('+919876543210');
    expect(normalizePhone('09876543210')).toBe('+919876543210');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('abc')).toBeNull();
  });
  it('normalizes and masks emails', () => {
    expect(normalizeEmail('  Asha@Example.COM ')).toBe('asha@example.com');
    expect(maskEmail('asha@example.com')).toBe('a****@example.com');
  });
});

describe('maskPhone', () => {
  it.each([
    ['+919876543210', '+91******3210'],
    ['9876543210', '******3210'],
    ['+442079460958', '+44******0958'],
    ['12', '***'],
  ])('%s → %s', (input, out) => expect(maskPhone(input)).toBe(out));
});
