import { pct, reportRange, round1 } from './report-range';

describe('reportRange', () => {
  const now = new Date('2026-12-20T20:00:00Z'); // 21 Dec 01:30 in Kolkata

  it('defaults to the last 30 local days ending today', () => {
    const r = reportRange({}, 'Asia/Kolkata', now);
    expect(r.to).toBe('2026-12-21');
    expect(r.from).toBe('2026-11-22');
    expect(r.days).toHaveLength(30);
  });

  it('uses the hospital time zone for the day boundaries', () => {
    const r = reportRange({ from: '2026-12-01', to: '2026-12-01' }, 'Asia/Kolkata', now);
    expect(r.start.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-01T18:30:00.000Z');
    expect(r.days).toEqual(['2026-12-01']);
  });

  it('accepts only one end of the range', () => {
    expect(reportRange({ from: '2026-12-10' }, 'Asia/Kolkata', now)).toMatchObject({ from: '2026-12-10', to: '2026-12-21' });
    expect(reportRange({ to: '2026-12-10' }, 'Asia/Kolkata', now)).toMatchObject({ from: '2026-11-11', to: '2026-12-10' });
    expect(reportRange({ from: '2027-01-05' }, 'Asia/Kolkata', now)).toMatchObject({ from: '2027-01-05', to: '2027-01-05' });
  });

  it('crosses month and year ends', () => {
    const r = reportRange({ from: '2026-12-30', to: '2027-01-02' }, 'UTC', now);
    expect(r.days).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });
});

describe('pct and round1', () => {
  it.each([
    [1, 3, 33.3],
    [2, 3, 66.7],
    [0, 0, 0],
    [5, 5, 100],
  ])('pct(%i, %i) = %d', (a, b, out) => expect(pct(a, b)).toBe(out));
  it('round1', () => {
    expect(round1(2.345)).toBe(2.3);
    expect(round1(null)).toBeNull();
  });
});

import { effectiveStatus } from './support-access.service';

describe('support grant effective status', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  it.each([
    ['REQUESTED', null, 'REQUESTED'],
    ['APPROVED', new Date('2026-12-20T10:30:00Z'), 'ACTIVE'],
    ['APPROVED', new Date('2026-12-20T10:00:00Z'), 'EXPIRED'],
    ['APPROVED', new Date('2026-12-20T09:00:00Z'), 'EXPIRED'],
    ['EXPIRED', new Date('2026-12-20T09:00:00Z'), 'EXPIRED'],
    ['REVOKED', null, 'REVOKED'],
    ['REJECTED', null, 'REJECTED'],
  ] as const)('%s ending %s is %s', (status, expiresAt, out) => {
    expect(effectiveStatus({ status, expiresAt }, now)).toBe(out);
  });
});
