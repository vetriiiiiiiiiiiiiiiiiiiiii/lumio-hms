import { base32Decode, base32Encode, hotp, otpauthUri, totp, verifyTotp, generateTotpSecret } from './totp';

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  // RFC 4226 Appendix D test vectors, secret "12345678901234567890".
  const rfcSecret = Buffer.from('12345678901234567890');
  it.each([
    [0n, '755224'],
    [1n, '287082'],
    [9n, '520489'],
  ])('HOTP counter %s', (counter, expected) => {
    expect(hotp(rfcSecret, counter)).toBe(expected);
  });

  it('RFC 6238 SHA-1 vector at T=59s (8-digit 94287082 → 6-digit 287082)', () => {
    expect(totp(base32Encode(rfcSecret), 59_000)).toBe('287082');
  });

  it('round-trips base32', () => {
    const s = generateTotpSecret();
    expect(base32Encode(base32Decode(s))).toBe(s);
  });

  it('accepts adjacent step, rejects replays and wrong codes', () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    const code = totp(secret, now - 30_000);
    const step = verifyTotp(secret, code, { nowMs: now });
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, code, { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, '000000x', { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, totp(secret, now - 120_000), { nowMs: now })).toBeNull();
  });

  it('builds an otpauth URI', () => {
    expect(otpauthUri('ABC', 'a@b.com')).toMatch(/^otpauth:\/\/totp\/Lumio%20HMS%3Aa%40b\.com\?secret=ABC/);
  });
});
