import { fefoPlan, isExpired } from './stock';
import { unitsRequested } from './pharmacy.service';
import { Prisma } from '@lumio/db';

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe('isExpired', () => {
  it.each([
    ['2026-12-18', '2026-12-19', true],
    ['2026-12-19', '2026-12-19', false],
    ['2026-12-20', '2026-12-19', false],
    ['2025-01-01', '2026-12-19', true],
  ])('expiry %s on %s → %p', (exp, today, out) => expect(isExpired(d(exp), today)).toBe(out));
});

describe('fefoPlan', () => {
  const today = '2026-12-19';
  const batches = [
    { batchId: 'late', expiryDate: d('2027-06-01'), available: 50 },
    { batchId: 'early', expiryDate: d('2027-01-10'), available: 10 },
    { batchId: 'expired', expiryDate: d('2026-12-01'), available: 100 },
    { batchId: 'empty', expiryDate: d('2026-12-25'), available: 0 },
    { batchId: 'today', expiryDate: d('2026-12-19'), available: 3 },
  ];
  it('takes the earliest usable expiry first, never expired or empty batches', () => {
    expect(fefoPlan(batches, 15, today)).toEqual([
      { batchId: 'today', quantity: 3 },
      { batchId: 'early', quantity: 10 },
      { batchId: 'late', quantity: 2 },
    ]);
  });
  it('takes from one batch when it is enough', () => expect(fefoPlan(batches, 2, today)).toEqual([{ batchId: 'today', quantity: 2 }]));
  it('returns what there is when stock is short', () => expect(fefoPlan(batches, 1000, today).reduce((s, p) => s + p.quantity, 0)).toBe(63));
  it('returns nothing when only expired stock exists', () => expect(fefoPlan([batches[2]!], 5, today)).toEqual([]));
  it('returns nothing for zero wanted', () => expect(fefoPlan(batches, 0, today)).toEqual([]));
  it('breaks expiry ties by batch id for a stable order', () => {
    const tie = [
      { batchId: 'b', expiryDate: d('2027-01-01'), available: 1 },
      { batchId: 'a', expiryDate: d('2027-01-01'), available: 1 },
    ];
    expect(fefoPlan(tie, 2, today).map((p) => p.batchId)).toEqual(['a', 'b']);
  });
});

describe('unitsRequested', () => {
  it.each([
    [null, null],
    ['15', 15],
    ['2.5', 3],
    ['0.2', 1],
    ['30.00', 30],
  ])('%p → %p', (q, out) => expect(unitsRequested(q === null ? null : new Prisma.Decimal(q))).toBe(out));
});
