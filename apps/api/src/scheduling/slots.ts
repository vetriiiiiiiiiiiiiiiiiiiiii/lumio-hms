import { dateOnlyString, dayOfWeek, zonedToUtc } from './time';

export interface ScheduleRule {
  id: string;
  departmentId: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  slotMinutes: number;
  capacity: number;
  validFrom: Date;
  validTo: Date | null;
  isActive: boolean;
}

export interface AvailabilityException {
  type: 'UNAVAILABLE' | 'EXTRA_HOURS';
  date: Date;
  startMinute: number | null;
  endMinute: number | null;
  departmentId: string | null;
  slotMinutes: number | null;
  capacity: number | null;
}

export interface GeneratedSlot {
  startMinute: number;
  endMinute: number;
  startAt: Date;
  endAt: Date;
  departmentId: string;
  capacity: number;
}

/**
 * Slots a doctor offers on one local date: weekly schedules valid that day, plus EXTRA_HOURS,
 * minus any slot overlapping an UNAVAILABLE window (a whole-day UNAVAILABLE removes everything).
 * When two rules produce the same start minute, the first one wins (no double-counting capacity).
 */
export function generateSlots(date: string, timeZone: string, schedules: ScheduleRule[], exceptions: AvailabilityException[]): GeneratedSlot[] {
  const dow = dayOfWeek(date);
  const todays = exceptions.filter((e) => dateOnlyString(e.date) === date);
  const blocks = todays.filter((e) => e.type === 'UNAVAILABLE');
  if (blocks.some((b) => b.startMinute === null)) return [];

  const windows: Array<{ start: number; end: number; slot: number; capacity: number; departmentId: string }> = [];
  for (const s of schedules) {
    if (!s.isActive || s.dayOfWeek !== dow) continue;
    if (dateOnlyString(s.validFrom) > date) continue;
    if (s.validTo && dateOnlyString(s.validTo) < date) continue;
    windows.push({ start: s.startMinute, end: s.endMinute, slot: s.slotMinutes, capacity: s.capacity, departmentId: s.departmentId });
  }
  for (const e of todays) {
    if (e.type !== 'EXTRA_HOURS' || e.startMinute === null || e.endMinute === null || !e.departmentId || !e.slotMinutes) continue;
    windows.push({ start: e.startMinute, end: e.endMinute, slot: e.slotMinutes, capacity: e.capacity ?? 1, departmentId: e.departmentId });
  }

  const byStart = new Map<number, GeneratedSlot>();
  for (const w of windows) {
    for (let m = w.start; m + w.slot <= w.end; m += w.slot) {
      const end = m + w.slot;
      const blocked = blocks.some((b) => m < (b.endMinute as number) && end > (b.startMinute as number));
      if (blocked || byStart.has(m)) continue;
      byStart.set(m, {
        startMinute: m,
        endMinute: end,
        startAt: zonedToUtc(date, m, timeZone),
        endAt: zonedToUtc(date, end, timeZone),
        departmentId: w.departmentId,
        capacity: w.capacity,
      });
    }
  }
  return [...byStart.values()].sort((a, b) => a.startMinute - b.startMinute);
}
