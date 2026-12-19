import { ageInYears, allocatePackagePrice, byPriorityThenAge, evaluate, isAbnormal, isCritical, pickRange, rangeText, type ParameterLike, type RangeLike } from './lab-logic';
import { sniffType } from './radiology.service';

const r = (over: Partial<RangeLike>): RangeLike => ({ sex: null, ageMinYears: null, ageMaxYears: null, low: null, high: null, criticalLow: null, criticalHigh: null, text: null, ...over });
const numeric: ParameterLike = { name: 'Haemoglobin', unit: 'g/dL', valueType: 'NUMERIC', options: [], normalOptions: [], decimals: 1 };
const option: ParameterLike = { name: 'Protein', unit: null, valueType: 'OPTION', options: ['Nil', 'Trace', '1+'], normalOptions: ['Nil'], decimals: 0 };
const text: ParameterLike = { ...numeric, name: 'Colour', valueType: 'TEXT' };

describe('ageInYears', () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  it.each([
    ['1990-06-15', '2026-06-14', 35],
    ['1990-06-15', '2026-06-15', 36],
    ['2000-02-29', '2025-02-28', 24],
    ['2000-02-29', '2025-03-01', 25],
    ['2026-01-01', '2026-12-31', 0],
    ['2027-01-01', '2026-12-31', 0],
  ])('born %s, on %s → %i', (dob, at, years) => {
    expect(ageInYears(d(dob), d(at))).toBe(years);
  });
});

describe('pickRange', () => {
  const general = r({ low: 12, high: 17 });
  const male = r({ sex: 'MALE', low: 13, high: 17 });
  const female = r({ sex: 'FEMALE', low: 12, high: 15 });
  const child = r({ ageMaxYears: 12, low: 11, high: 14 });
  const maleChild = r({ sex: 'MALE', ageMaxYears: 12, low: 11.5, high: 14.5 });
  const all = [general, male, female, child, maleChild];
  it('prefers a sex-specific range', () => expect(pickRange(all, 'MALE', 40)).toBe(male));
  it('falls back to the general range for unknown sex', () => expect(pickRange(all, null, 40)).toBe(general));
  it('uses an age range when it matches', () => expect(pickRange(all, 'FEMALE', 8)).toBe(female));
  it('prefers sex + age over sex alone', () => expect(pickRange(all, 'MALE', 8)).toBe(maleChild));
  it('treats the upper age as exclusive', () => expect(pickRange([child, general], null, 12)).toBe(general));
  it('treats the lower age as inclusive', () => expect(pickRange([r({ ageMinYears: 60, low: 1 }), general], null, 60)!.low).toBe(1));
  it('returns null when nothing matches', () => expect(pickRange([male], 'FEMALE', 30)).toBeNull());
  it('returns null for no ranges', () => expect(pickRange([], 'MALE', 30)).toBeNull());
});

describe('rangeText', () => {
  it.each([
    [r({ low: 12, high: 15 }), 1, '12–15'],
    [r({ low: 0.6, high: 1.1 }), 2, '0.6–1.1'],
    [r({ high: 200 }), 0, '< 200'],
    [r({ low: 40 }), 0, '> 40'],
    [r({ text: 'Negative' }), 0, 'Negative'],
    [r({}), 0, null],
    [null, 0, null],
  ])('%j → %p', (range, decimals, out) => expect(rangeText(range, decimals)).toBe(out));
});

describe('evaluate', () => {
  const range = r({ low: 12, high: 15, criticalLow: 7, criticalHigh: 20 });
  it.each([
    ['13', 'NORMAL'],
    ['12', 'NORMAL'],
    ['15', 'NORMAL'],
    ['11.9', 'LOW'],
    ['15.1', 'HIGH'],
    ['6.9', 'CRITICAL_LOW'],
    ['20.5', 'CRITICAL_HIGH'],
    ['7', 'LOW'],
    ['20', 'HIGH'],
    [' 13 ', 'NORMAL'],
    ['.5', 'CRITICAL_LOW'],
  ])('numeric %p → %s', (value, flag) => expect(evaluate(numeric, value, range).flag).toBe(flag));
  it('stores the trimmed value and the number', () => expect(evaluate(numeric, ' 13.50 ', range)).toEqual({ value: '13.50', numericValue: 13.5, flag: 'NORMAL' }));
  it('is NORMAL without a range', () => expect(evaluate(numeric, '999', null).flag).toBe('NORMAL'));
  it.each(['abc', '1e5', '12,5', '', '--1', '1.2.3', 'Infinity'])('rejects non-numeric %p', (v) => expect(() => evaluate(numeric, v, range)).toThrow(/enter a number/));
  it('rejects absurdly large numbers', () => expect(() => evaluate(numeric, '99999999999', range)).toThrow());
  it('accepts negative numbers (e.g. base excess)', () => expect(evaluate(numeric, '-2.5', r({ low: -2, high: 2 })).flag).toBe('LOW'));
  it('matches options case-insensitively and stores the canonical form', () => expect(evaluate(option, 'nil', null)).toEqual({ value: 'Nil', numericValue: null, flag: 'NORMAL' }));
  it('flags an option outside the normal set', () => expect(evaluate(option, '1+', null).flag).toBe('ABNORMAL'));
  it('rejects an unknown option', () => expect(() => evaluate(option, '3+', null)).toThrow(/choose one of/));
  it('treats every option as normal when no normal set is defined', () => expect(evaluate({ ...option, normalOptions: [] }, '1+', null).flag).toBe('NORMAL'));
  it('takes the abnormal flag for text from the user', () => {
    expect(evaluate(text, 'Red', null, true).flag).toBe('ABNORMAL');
    expect(evaluate(text, 'Pale yellow', null).flag).toBe('NORMAL');
  });
});

describe('flag helpers', () => {
  it('identifies critical flags', () => {
    expect(isCritical('CRITICAL_LOW')).toBe(true);
    expect(isCritical('CRITICAL_HIGH')).toBe(true);
    expect(isCritical('HIGH')).toBe(false);
  });
  it('identifies abnormal flags', () => {
    expect(isAbnormal('NORMAL')).toBe(false);
    for (const f of ['LOW', 'HIGH', 'CRITICAL_LOW', 'CRITICAL_HIGH', 'ABNORMAL'] as const) expect(isAbnormal(f)).toBe(true);
  });
});

describe('allocatePackagePrice', () => {
  it('splits in proportion and sums exactly', () => {
    const shares = allocatePackagePrice(400, [350, 120]);
    expect(shares).toEqual([297.87, 102.13]);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(400, 10);
  });
  it.each([
    [1100, [350, 120, 600, 200]],
    [999.99, [100, 100, 100]],
    [1, [1, 1, 1]],
    [0, [100, 200]],
  ])('sums to %p for %j', (price, list) => {
    const shares = allocatePackagePrice(price, list);
    expect(Math.round(shares.reduce((a, b) => a + b, 0) * 100)).toBe(Math.round(price * 100));
    expect(shares.every((s) => s >= 0)).toBe(true);
  });
  it('splits evenly when list prices are all zero', () => expect(allocatePackagePrice(10, [0, 0])).toEqual([5, 5]));
  it('handles a single test', () => expect(allocatePackagePrice(250, [300])).toEqual([250]));
});

describe('byPriorityThenAge', () => {
  it('puts STAT, then URGENT, then ROUTINE, oldest first', () => {
    const t = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
    const rows = [
      { id: 'r-new', priority: 'ROUTINE' as const, createdAt: t(5) },
      { id: 'u', priority: 'URGENT' as const, createdAt: t(9) },
      { id: 's', priority: 'STAT' as const, createdAt: t(10) },
      { id: 'r-old', priority: 'ROUTINE' as const, createdAt: t(1) },
    ];
    expect(rows.sort(byPriorityThenAge).map((x) => x.id)).toEqual(['s', 'u', 'r-old', 'r-new']);
  });
});

describe('sniffType', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const pdf = Buffer.from('%PDF-1.7\n...');
  const dicom = Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), Buffer.alloc(10)]);
  it.each([
    [png, 'image/png', true],
    [jpg, 'image/jpeg', true],
    [pdf, 'application/pdf', true],
    [dicom, 'application/dicom', true],
    [png, 'image/jpeg', false],
    [jpg, 'application/pdf', false],
    [pdf, 'image/png', false],
    [Buffer.alloc(140), 'application/dicom', false],
    [png, 'text/plain', false],
  ])('%#: declared %s → %p', (data, type, ok) => expect(sniffType(data, type)).toBe(ok));
});
