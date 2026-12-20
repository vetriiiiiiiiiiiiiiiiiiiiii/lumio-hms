/**
 * Removes personal and secret data from error text before it leaves the server (Sentry) or is
 * stored for platform staff. Error messages can echo input, so this runs on every message.
 */
const RULES: Array<[RegExp, string]> = [
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[token]'],
  [/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[credential]'],
  [/\b(?:re|sk|pk|rk|whsec)_[A-Za-z0-9]{8,}\b/g, '[secret]'],
  [/\$argon2[a-z]*\$[^\s"']+/g, '[hash]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\bLUM-[A-Z]{1,3}-\d{3,}\b/g, '[record-id]'],
  // Aadhaar-like 12 digits, card-like 13–19 digits, phone numbers with or without +91 and spaces.
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}(?:[ -]?\d{1,7})?\b/g, '[number]'],
  [/(?:\+?\d{1,3}[ -]?)?(?:\(?\d{2,5}\)?[ -]?)?\d{3,5}[ -]?\d{4,5}\b/g, '[number]'],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[id]'], // PAN
  [/(password|passwd|secret|token|otp|code)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[redacted]'],
];

export function scrubText(input: string, max = 1000): string {
  let out = input;
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

/** Stack frames keep file and line only; no source lines or argument values. */
export function scrubStack(stack: string | undefined, maxFrames = 30): string | undefined {
  if (!stack) return undefined;
  const lines = stack.split('\n');
  const head = scrubText(lines[0] ?? '', 300);
  const frames = lines.slice(1).filter((l) => /^\s+at /.test(l)).slice(0, maxFrames).map((l) => scrubText(l.replace(/\/Users\/[^/]+|\/home\/[^/]+/g, '~'), 300));
  return [head, ...frames].join('\n');
}
