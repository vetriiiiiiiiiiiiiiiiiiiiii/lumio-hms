import { bedDays } from './admissions.service';

const t = (iso: string) => new Date(iso);

describe('bedDays', () => {
  it.each([
    ['a few minutes', '2026-12-19T10:00:00Z', '2026-12-19T10:05:00Z', 1],
    ['exactly 24 hours', '2026-12-19T10:00:00Z', '2026-12-20T10:00:00Z', 1],
    ['24 hours and a minute', '2026-12-19T10:00:00Z', '2026-12-20T10:01:00Z', 2],
    ['three and a half days', '2026-12-19T00:00:00Z', '2026-12-22T12:00:00Z', 4],
    ['the same instant', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z', 1],
    ['across a month end', '2026-12-30T08:00:00Z', '2027-01-02T07:00:00Z', 3],
  ])('%s → %i day(s)', (_l, a, b, n) => expect(bedDays(t(a), t(b))).toBe(n));
});
