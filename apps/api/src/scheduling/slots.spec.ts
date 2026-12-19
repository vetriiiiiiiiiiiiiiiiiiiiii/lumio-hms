import { generateSlots, type AvailabilityException, type ScheduleRule } from './slots';
import { dateOnly } from './time';

const TZ = 'Asia/Kolkata';
const DEPT = 'dept-1';
const DEPT2 = 'dept-2';
// 2026-12-21 is a Monday (dayOfWeek 1).
const MONDAY = '2026-12-21';

function rule(over: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'r1',
    departmentId: DEPT,
    dayOfWeek: 1,
    startMinute: 9 * 60,
    endMinute: 12 * 60,
    slotMinutes: 15,
    capacity: 1,
    validFrom: dateOnly('2026-01-01'),
    validTo: null,
    isActive: true,
    ...over,
  };
}

function exc(over: Partial<AvailabilityException>): AvailabilityException {
  return { type: 'UNAVAILABLE', date: dateOnly(MONDAY), startMinute: null, endMinute: null, departmentId: null, slotMinutes: null, capacity: null, ...over };
}

describe('generateSlots', () => {
  it('splits a 09:00–12:00 session into 12 fifteen-minute slots', () => {
    const slots = generateSlots(MONDAY, TZ, [rule()], []);
    expect(slots).toHaveLength(12);
    expect(slots[0]!.startAt.toISOString()).toBe('2026-12-21T03:30:00.000Z');
    expect(slots[11]!.endAt.toISOString()).toBe('2026-12-21T06:30:00.000Z');
  });

  it.each([
    [10, 18],
    [15, 12],
    [20, 9],
    [30, 6],
    [45, 4],
    [60, 3],
    [90, 2],
    [180, 1],
    [240, 0],
  ])('slot length %i min gives %i slots in 3 hours (partial slots dropped)', (len, count) => {
    expect(generateSlots(MONDAY, TZ, [rule({ slotMinutes: len })], [])).toHaveLength(count);
  });

  it('only uses rules for the matching weekday', () => {
    expect(generateSlots(MONDAY, TZ, [rule({ dayOfWeek: 2 })], [])).toHaveLength(0);
    expect(generateSlots('2026-12-22', TZ, [rule({ dayOfWeek: 2 })], [])).toHaveLength(12);
  });

  it('ignores inactive rules', () => {
    expect(generateSlots(MONDAY, TZ, [rule({ isActive: false })], [])).toHaveLength(0);
  });

  it.each([
    ['2026-12-22', null, 0],
    ['2026-12-21', null, 12],
    ['2026-01-01', '2026-12-20', 0],
    ['2026-01-01', '2026-12-21', 12],
    ['2026-12-21', '2026-12-21', 12],
  ])('respects validity from %s to %s', (from, to, count) => {
    expect(generateSlots(MONDAY, TZ, [rule({ validFrom: dateOnly(from), validTo: to ? dateOnly(to) : null })], [])).toHaveLength(count);
  });

  it('a whole-day leave removes every slot', () => {
    expect(generateSlots(MONDAY, TZ, [rule()], [exc({})])).toHaveLength(0);
  });

  it('leave on another date has no effect', () => {
    expect(generateSlots(MONDAY, TZ, [rule()], [exc({ date: dateOnly('2026-12-22') })])).toHaveLength(12);
  });

  it.each([
    [600, 660, 8],
    [540, 555, 11],
    [545, 550, 11],
    [660, 720, 8],
    [0, 1440, 0],
    [720, 780, 12],
  ])('partial leave %i–%i leaves %i slots (any overlap blocks the slot)', (s, e, count) => {
    expect(generateSlots(MONDAY, TZ, [rule()], [exc({ startMinute: s, endMinute: e })])).toHaveLength(count);
  });

  it('extra hours add slots in their department', () => {
    const slots = generateSlots(MONDAY, TZ, [rule()], [exc({ type: 'EXTRA_HOURS', startMinute: 14 * 60, endMinute: 15 * 60, departmentId: DEPT2, slotMinutes: 20, capacity: 2 })]);
    expect(slots).toHaveLength(15);
    const extra = slots.filter((s) => s.departmentId === DEPT2);
    expect(extra).toHaveLength(3);
    expect(extra.every((s) => s.capacity === 2)).toBe(true);
  });

  it('extra hours work on a day with no weekly schedule', () => {
    const slots = generateSlots('2026-12-20', TZ, [rule()], [exc({ date: dateOnly('2026-12-20'), type: 'EXTRA_HOURS', startMinute: 600, endMinute: 660, departmentId: DEPT, slotMinutes: 30, capacity: 1 })]);
    expect(slots.map((s) => s.startMinute)).toEqual([600, 630]);
  });

  it('leave also blocks extra hours', () => {
    const slots = generateSlots(MONDAY, TZ, [], [
      exc({ type: 'EXTRA_HOURS', startMinute: 600, endMinute: 660, departmentId: DEPT, slotMinutes: 30, capacity: 1 }),
      exc({ startMinute: 600, endMinute: 630 }),
    ]);
    expect(slots.map((s) => s.startMinute)).toEqual([630]);
  });

  it('two sessions in a day are merged and sorted', () => {
    const slots = generateSlots(MONDAY, TZ, [rule({ startMinute: 17 * 60, endMinute: 18 * 60, slotMinutes: 30 }), rule({ startMinute: 9 * 60, endMinute: 10 * 60, slotMinutes: 30 })], []);
    expect(slots.map((s) => s.startMinute)).toEqual([540, 570, 1020, 1050]);
  });

  it('overlapping rules do not double the same start time', () => {
    const slots = generateSlots(MONDAY, TZ, [rule({ capacity: 1 }), rule({ id: 'r2', capacity: 5 })], []);
    expect(slots).toHaveLength(12);
    expect(slots[0]!.capacity).toBe(1);
  });

  it('carries capacity and department from the rule', () => {
    const [s] = generateSlots(MONDAY, TZ, [rule({ capacity: 4, departmentId: DEPT2 })], []);
    expect(s!.capacity).toBe(4);
    expect(s!.departmentId).toBe(DEPT2);
  });

  it('a session ending at midnight ends at 18:30 UTC', () => {
    const slots = generateSlots(MONDAY, TZ, [rule({ startMinute: 1380, endMinute: 1440, slotMinutes: 30 })], []);
    expect(slots.at(-1)!.endAt.toISOString()).toBe('2026-12-21T18:30:00.000Z');
  });

  it('uses the hospital timezone for UTC times', () => {
    const [s] = generateSlots(MONDAY, 'UTC', [rule()], []);
    expect(s!.startAt.toISOString()).toBe('2026-12-21T09:00:00.000Z');
  });
});
