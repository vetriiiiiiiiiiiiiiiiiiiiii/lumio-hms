import { APPOINTMENT_TRANSITIONS, canTransition, isTerminal, releasesSlot, type AppointmentStatus } from './status';

const ALL: AppointmentStatus[] = ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED'];
const ALLOWED = new Set(Object.entries(APPOINTMENT_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}->${to}`)));

describe('appointment status machine', () => {
  const pairs = ALL.flatMap((from) => ALL.map((to) => [from, to] as const));
  it.each(pairs)('%s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(ALLOWED.has(`${from}->${to}`));
  });

  it.each([
    ['CONFIRMED', 'CHECKED_IN', true],
    ['CHECKED_IN', 'IN_CONSULTATION', true],
    ['IN_CONSULTATION', 'COMPLETED', true],
    ['CONFIRMED', 'COMPLETED', false],
    ['COMPLETED', 'CANCELLED', false],
    ['CANCELLED', 'CONFIRMED', false],
    ['IN_CONSULTATION', 'CANCELLED', false],
    ['CHECKED_IN', 'RESCHEDULED', false],
  ] as const)('business rule %s -> %s is %s', (from, to, ok) => expect(canTransition(from, to)).toBe(ok));

  it.each([
    ['COMPLETED', true],
    ['CANCELLED', true],
    ['NO_SHOW', true],
    ['RESCHEDULED', true],
    ['CONFIRMED', false],
    ['PENDING', false],
    ['CHECKED_IN', false],
    ['IN_CONSULTATION', false],
  ] as const)('%s terminal = %s', (s, t) => expect(isTerminal(s)).toBe(t));

  it.each([
    ['CONFIRMED', 'CANCELLED', true],
    ['CONFIRMED', 'RESCHEDULED', true],
    ['PENDING', 'CANCELLED', true],
    ['CHECKED_IN', 'CANCELLED', true],
    ['CONFIRMED', 'NO_SHOW', false],
    ['CONFIRMED', 'CHECKED_IN', false],
    ['IN_CONSULTATION', 'COMPLETED', false],
  ] as const)('releasesSlot %s -> %s = %s', (from, to, r) => expect(releasesSlot(from, to)).toBe(r));
});
