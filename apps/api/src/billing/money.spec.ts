import { lineAmounts, paise, rupees, zonedDayRange } from './money';

describe('paise and rupees', () => {
  it.each([
    [0.1 + 0.2, 30],
    [1.01, 101],
    [19.99, 1999],
    [2.2, 220],
    [591.78, 59178],
    [0, 0],
  ])('%p rupees → %p paise', (r, p) => expect(paise(r)).toBe(p));
  it('round-trips', () => expect(rupees(paise(514.78))).toBe(514.78));
});

describe('lineAmounts', () => {
  it.each([
    [1, 500, 0, 0, { gross: 500, taxAmount: 0, lineTotal: 500 }],
    [6, 2.2, 0, 12, { gross: 13.2, taxAmount: 1.58, lineTotal: 14.78 }],
    [2, 150, 0, 18, { gross: 300, taxAmount: 54, lineTotal: 354 }],
    [1, 500, 100, 0, { gross: 500, taxAmount: 0, lineTotal: 400 }],
    [1, 150, 50, 18, { gross: 150, taxAmount: 18, lineTotal: 118 }],
    [3, 33.33, 0, 5, { gross: 99.99, taxAmount: 5, lineTotal: 104.99 }],
    [1, 100, 100, 18, { gross: 100, taxAmount: 0, lineTotal: 0 }],
    [0.5, 199.99, 0, 0, { gross: 100, taxAmount: 0, lineTotal: 100 }],
  ])('%p × %p − %p at %p%%', (q, u, disc, rate, out) => expect(lineAmounts(q, u, disc, rate)).toEqual(out));
  it('refuses a discount above the line', () => expect(() => lineAmounts(1, 100, 100.01, 0)).toThrow(RangeError));
});

describe('zonedDayRange', () => {
  it('bounds an Indian calendar day in UTC', () => {
    const r = zonedDayRange('2026-12-19', 'Asia/Kolkata');
    expect(r.start.toISOString()).toBe('2026-12-18T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-19T18:30:00.000Z');
  });
  it('handles a zone with daylight saving', () => {
    const r = zonedDayRange('2026-03-08', 'America/New_York');
    expect((r.end.getTime() - r.start.getTime()) / 3_600_000).toBe(23);
  });
});
