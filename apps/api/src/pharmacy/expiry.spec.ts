import { daysLeft, expiryStage } from './expiry.service';

describe('expiry stages', () => {
  it.each([
    ['2026-12-22', -1, 'EXPIRED'],
    ['2026-12-23', 0, 'DAYS_30'],
    ['2027-01-22', 30, 'DAYS_30'],
    ['2027-01-23', 31, 'DAYS_90'],
    ['2027-03-23', 90, 'DAYS_90'],
    ['2027-03-24', 91, 'LATER'],
  ])('%s is %i days away: %s', (date, days, stage) => {
    expect(daysLeft(date, '2026-12-23')).toBe(days);
    expect(expiryStage(days)).toBe(stage);
  });
});
