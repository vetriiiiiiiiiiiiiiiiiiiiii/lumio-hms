/** Normalizes an email for uniqueness checks (case-insensitive, trimmed). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Normalizes an Indian or international phone number to E.164-like digits with a leading "+".
 * Ten-digit numbers are assumed to be Indian mobile numbers (+91).
 * Returns null when the input cannot be a phone number.
 */
export function normalizePhone(phone: string, defaultCountryCode = '91'): string | null {
  const digits = phone.replace(/[^\d+]/g, '');
  if (/^\+\d{8,15}$/.test(digits)) return digits;
  const bare = digits.replace(/^\+/, '');
  if (/^0?\d{10}$/.test(bare)) return `+${defaultCountryCode}${bare.slice(-10)}`;
  if (/^\d{11,15}$/.test(bare)) return `+${bare}`;
  return null;
}

/** Masks an email for display in logs and audit summaries: r****@example.com */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!user || !domain) return '***';
  return `${user[0]}****@${domain}`;
}
