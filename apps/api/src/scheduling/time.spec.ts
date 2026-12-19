import { addDays, dateOnly, dateOnlyString, dayOfWeek, isValidTimeZone, localDate, localMinute, minuteToClock, offsetMinutes, zonedToUtc } from './time';

describe('time helpers', () => {
  const IST = 'Asia/Kolkata';

  it.each([
    ['2026-12-19', 540, '2026-12-19T03:30:00.000Z'],
    ['2026-12-19', 0, '2026-12-18T18:30:00.000Z'],
    ['2026-12-19', 1440, '2026-12-19T18:30:00.000Z'],
    ['2026-12-31', 1410, '2026-12-31T18:00:00.000Z'],
    ['2027-03-01', 330, '2027-03-01T00:00:00.000Z'],
  ])('zonedToUtc(%s, %i) in IST = %s', (date, minute, expected) => {
    expect(zonedToUtc(date, minute, IST).toISOString()).toBe(expected);
  });

  it.each([
    ['UTC', '2026-12-19', 600, '2026-12-19T10:00:00.000Z'],
    ['America/New_York', '2026-07-01', 540, '2026-07-01T13:00:00.000Z'],
    ['America/New_York', '2026-12-01', 540, '2026-12-01T14:00:00.000Z'],
    ['Asia/Dubai', '2026-12-19', 480, '2026-12-19T04:00:00.000Z'],
    ['Asia/Kathmandu', '2026-12-19', 600, '2026-12-19T04:15:00.000Z'],
  ])('zonedToUtc in %s', (tz, date, minute, expected) => {
    expect(zonedToUtc(date, minute, tz).toISOString()).toBe(expected);
  });

  it.each([
    ['2026-12-18T18:29:59.000Z', '2026-12-18', 1439],
    ['2026-12-18T18:30:00.000Z', '2026-12-19', 0],
    ['2026-12-19T03:30:00.000Z', '2026-12-19', 540],
    ['2026-12-19T18:29:00.000Z', '2026-12-19', 1439],
  ])('localDate/localMinute of %s in IST', (iso, date, minute) => {
    const d = new Date(iso);
    expect(localDate(d, IST)).toBe(date);
    expect(localMinute(d, IST)).toBe(minute);
  });

  it('round-trips every 15 minutes of a day', () => {
    for (let m = 0; m < 1440; m += 15) {
      const utc = zonedToUtc('2026-12-19', m, IST);
      expect(localDate(utc, IST)).toBe('2026-12-19');
      expect(localMinute(utc, IST)).toBe(m);
    }
  });

  it('IST offset is +330 minutes', () => {
    expect(offsetMinutes(new Date('2026-06-01T00:00:00Z'), IST)).toBe(330);
  });

  it.each([
    ['2026-12-19', 6],
    ['2026-12-20', 0],
    ['2026-12-21', 1],
    ['2027-01-01', 5],
    ['2028-02-29', 2],
  ])('dayOfWeek(%s) = %i', (date, dow) => {
    expect(dayOfWeek(date)).toBe(dow);
  });

  it.each([
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2027-02-28', 1, '2027-03-01'],
    ['2026-12-19', -19, '2026-11-30'],
    ['2026-12-19', 90, '2027-03-19'],
  ])('addDays(%s, %i) = %s', (date, n, expected) => {
    expect(addDays(date, n)).toBe(expected);
  });

  it.each([
    [0, '00:00'],
    [5, '00:05'],
    [545, '09:05'],
    [1439, '23:59'],
    [1440, '24:00'],
  ])('minuteToClock(%i) = %s', (m, s) => expect(minuteToClock(m)).toBe(s));

  it('dateOnly round-trips', () => {
    expect(dateOnlyString(dateOnly('2026-12-19'))).toBe('2026-12-19');
  });

  it('validates time zones', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
