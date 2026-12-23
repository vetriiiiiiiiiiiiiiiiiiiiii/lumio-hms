/** Pure helpers behind the pharmacist's assistance: how many units a course needs, and which names count as the same medicine. */

const PER_DAY: Array<[RegExp, number]> = [
  [/^(once (daily|a day|per day)|od|daily|every day|at night|at bedtime|hs|in the morning|every 24 hours)$/, 1],
  [/^(twice (daily|a day|per day)|two times a day|bd|bid|every 12 hours)$/, 2],
  [/^(three times (a day|daily)|thrice (daily|a day)|tds|tid|every 8 hours)$/, 3],
  [/^(four times (a day|daily)|qid|qds|every 6 hours)$/, 4],
];

/** Doses a day, or null when the text cannot be read safely (for example "when required"). */
export function dosesPerDay(frequency: string): number | null {
  const f = frequency.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  const pattern = /^(\d)\s*-\s*(\d)\s*-\s*(\d)(?:\s*-\s*(\d))?$/.exec(f);
  if (pattern) return pattern.slice(1).reduce((s, n) => s + Number(n ?? 0), 0) || null;
  return PER_DAY.find(([re]) => re.test(f))?.[1] ?? null;
}

/** Whole or half tablets per dose. Weights and volumes ("500 mg", "5 ml") are not counted: they depend on the pack. */
export function unitsPerDose(dose: string): number | null {
  const m = /^(\d+(?:\.\d+)?|\u00bd|1\/2|half)\s*(?:a\s+)?(tablets?|tabs?|capsules?|caps?)$/i.exec(dose.trim());
  if (!m) return null;
  const n = /^(\u00bd|1\/2|half)$/i.test(m[1]!) ? 0.5 : Number(m[1]);
  return n > 0 && n <= 10 ? n : null;
}

/** Units for the whole course, rounded up, or null when any part is missing or unreadable. */
export function courseQuantity(i: { dose: string; frequency: string; durationDays: number | null }): number | null {
  const perDose = unitsPerDose(i.dose);
  const perDay = dosesPerDay(i.frequency);
  if (perDose === null || perDay === null || !i.durationDays) return null;
  return Math.ceil(perDose * perDay * i.durationDays);
}

const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Same generic, strength and form: may be given in place of the other brand. */
export const isEquivalent = (a: { genericName: string; strength: string | null; form: string }, b: { genericName: string; strength: string | null; form: string }) =>
  norm(a.genericName) === norm(b.genericName) && norm(a.strength) === norm(b.strength) && norm(a.form) === norm(b.form);
