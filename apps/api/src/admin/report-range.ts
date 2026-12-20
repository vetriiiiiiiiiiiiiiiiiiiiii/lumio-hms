import { addDays, localDate, zonedToUtc } from '../scheduling/time';

export interface ReportRange {
  from: string;
  to: string;
  timeZone: string;
  start: Date;
  end: Date;
  days: string[];
}

/** Local calendar days [from, to] in the hospital's time zone; default: the last 30 days up to today. */
export function reportRange(q: { from?: string; to?: string }, timeZone: string, now = new Date()): ReportRange {
  const today = localDate(now, timeZone);
  const to = q.to ?? (q.from && q.from > today ? q.from : today);
  const from = q.from ?? addDays(to, -29);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, timeZone, start: zonedToUtc(from, 0, timeZone), end: zonedToUtc(addDays(to, 1), 0, timeZone), days };
}

export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
export const round1 = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
