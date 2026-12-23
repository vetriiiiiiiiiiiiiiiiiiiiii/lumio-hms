import { courseQuantity, dosesPerDay, isEquivalent, unitsPerDose } from './assist';

describe('pharmacy assistance', () => {
  it.each([['Once daily', 1], ['Twice daily', 2], ['Twice a day', 2], ['Three times a day', 3], ['Four times a day', 4], ['At night', 1], ['BD', 2], ['1-0-1', 2], ['1 - 1 - 1', 3]])('reads "%s" as %d a day', (f, n) => expect(dosesPerDay(f)).toBe(n));
  it.each(['When required', 'Once a week', 'SOS', '0-0-0', 'as directed', ''])('does not guess "%s"', (f) => expect(dosesPerDay(f)).toBeNull());
  it.each([['1 tablet', 1], ['2 tablets', 2], ['1 cap', 1], ['half tablet', 0.5], ['1/2 tab', 0.5]])('reads the dose "%s"', (d, n) => expect(unitsPerDose(d)).toBe(n));
  it.each(['500 mg', '5 ml', '1', '2 puffs', '1-2 tablets', '0 tablets', '500 tablets'])('does not guess the dose "%s"', (d) => expect(unitsPerDose(d)).toBeNull());
  it('works out the course and rounds up', () => {
    expect(courseQuantity({ dose: '1 tablet', frequency: 'Three times a day', durationDays: 5 })).toBe(15);
    expect(courseQuantity({ dose: 'half tablet', frequency: 'Once daily', durationDays: 5 })).toBe(3);
    expect(courseQuantity({ dose: '1 tablet', frequency: 'Once daily', durationDays: null })).toBeNull();
    expect(courseQuantity({ dose: '1 tablet', frequency: 'When required', durationDays: 5 })).toBeNull();
  });
  it('treats only the same generic, strength and form as equivalent', () => {
    const a = { genericName: 'Paracetamol', strength: '500 mg', form: 'Tablet' };
    expect(isEquivalent(a, { genericName: 'paracetamol', strength: '500mg', form: 'tablet' })).toBe(true);
    expect(isEquivalent(a, { ...a, strength: '650 mg' })).toBe(false);
    expect(isEquivalent(a, { ...a, form: 'Syrup' })).toBe(false);
    expect(isEquivalent(a, { ...a, strength: null })).toBe(false);
  });
});
