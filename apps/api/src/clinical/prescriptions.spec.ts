import { allergyConflicts } from './prescriptions.service';
import { toVitalView } from './views';

describe('allergyConflicts', () => {
  const m = (...names: string[]) => names.map((medicineName) => ({ medicineName }));
  it.each([
    ['Penicillin V 250 mg', 'Penicillin'],
    ['penicillin', 'PENICILLIN'],
    ['Amoxicillin + Clavulanic acid', 'Amoxicillin'],
    ['Ibuprofen 400', 'ibuprofen'],
    ['Tab. Aspirin 75', 'Aspirin'],
    ['Sulfamethoxazole', 'Sulfamethoxazole'],
    ['Amox 500', 'Amoxicillin'],
  ])('flags %s for allergy to %s', (med, allergen) => {
    expect(allergyConflicts(m(med), [allergen])).toEqual([{ medicine: med, allergen }]);
  });
  it.each([
    ['Paracetamol', 'Penicillin'],
    ['Cetirizine', 'Ibuprofen'],
    ['Pantoprazole', 'Sulfa drugs'],
    ['Metformin', ''],
  ])('does not flag %s for allergy to %p', (med, allergen) => {
    expect(allergyConflicts(m(med), [allergen])).toEqual([]);
  });
  it('ignores short word fragments', () => {
    expect(allergyConflicts(m('Vit D3'), ['Vitamin K'])).toEqual([]);
  });
  it('reports every conflicting pair', () => {
    expect(allergyConflicts(m('Aspirin', 'Ibuprofen', 'Paracetamol'), ['aspirin', 'ibuprofen'])).toHaveLength(2);
  });
  it('handles no allergies and no items', () => {
    expect(allergyConflicts(m('Aspirin'), [])).toEqual([]);
    expect(allergyConflicts([], ['Aspirin'])).toEqual([]);
  });
});

describe('toVitalView', () => {
  const base = {
    id: 'v1', hospitalId: 'h', patientId: 'p', visitId: null, recordedById: 's', recordedAt: new Date('2026-12-19T04:00:00Z'),
    temperatureC: null, pulseBpm: null, respiratoryRate: null, systolicMmHg: null, diastolicMmHg: null, spo2Percent: null,
    weightKg: null, heightCm: null, bloodGlucoseMgDl: null, painScore: null, notes: null, enteredInError: false,
    errorReason: null, errorMarkedById: null, errorMarkedAt: null, createdAt: new Date(),
  };
  const dec = (n: number) => ({ toString: () => String(n), valueOf: () => n }) as never;
  it('derives BMI from weight and height', () => {
    expect(toVitalView({ ...base, weightKg: dec(70), heightCm: dec(170) }).bmi).toBe(24.2);
    expect(toVitalView({ ...base, weightKg: dec(95), heightCm: dec(160) }).bmi).toBe(37.1);
  });
  it('leaves BMI empty without both values', () => {
    expect(toVitalView({ ...base, weightKg: dec(70) }).bmi).toBeNull();
    expect(toVitalView(base).bmi).toBeNull();
  });
  it('converts decimals to numbers', () => {
    expect(toVitalView({ ...base, temperatureC: dec(37.8) }).temperatureC).toBe(37.8);
  });
});
