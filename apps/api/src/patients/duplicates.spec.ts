import { DUPLICATE_THRESHOLD, levenshtein, nameSimilarity, normalizeName, scoreCandidate } from './duplicates';

describe('normalizeName', () => {
  it.each([
    ['  Asha   Raman ', 'asha raman'],
    ['Dr. Asha Raman', 'asha raman'],
    ['Mrs Asha Raman', 'asha raman'],
    ['ASHA-RAMAN', 'asha raman'],
    ['Renée Zoë', 'renee zoe'],
    ['Baby of Priya', 'of priya'],
    ['K. Murugan', 'k murugan'],
    ['', ''],
  ])('%j -> %j', (input, out) => expect(normalizeName(input)).toBe(out));
});

describe('levenshtein', () => {
  it.each([
    ['', '', 0],
    ['a', '', 1],
    ['', 'abc', 3],
    ['kitten', 'sitting', 3],
    ['asha', 'aasha', 1],
    ['raman', 'ramen', 1],
    ['same', 'same', 0],
  ])('%s / %s = %i', (a, b, d) => expect(levenshtein(a, b)).toBe(d));
});

describe('nameSimilarity', () => {
  it.each([
    ['Asha Raman', 'Asha Raman', 1],
    ['Asha Raman', 'raman asha', 0.97],
  ])('%s ~ %s = %f', (a, b, s) => expect(nameSimilarity(a, b)).toBe(s));

  it.each([
    ['Asha Raman', 'Aasha Raman'],
    ['Murugan K', 'Murugan Kumar'],
    ['Priya Lakshmi', 'Priya Laxmi'],
    ['Mohammed Ali', 'Mohamed Ali'],
  ])('%s is similar to %s', (a, b) => expect(nameSimilarity(a, b)).toBeGreaterThanOrEqual(0.75));

  it.each([
    ['Asha Raman', 'Vikram Sethu'],
    ['Priya', 'Karthik'],
    ['John Peter', 'Meena Devi'],
  ])('%s is not similar to %s', (a, b) => expect(nameSimilarity(a, b)).toBeLessThan(0.6));

  it('empty names are not similar', () => expect(nameSimilarity('', 'Asha')).toBe(0));
});

describe('scoreCandidate', () => {
  const existing = { id: 'p1', fullName: 'Asha Raman', dateOfBirth: '1990-04-12', phones: ['+919876543210'], emails: ['asha@example.com'] };

  it('same name and DOB is a strong match', () => {
    const s = scoreCandidate({ fullName: 'Asha Raman', dateOfBirth: '1990-04-12' }, existing);
    expect(s.reasons).toEqual(['SAME_NAME_AND_DOB']);
    expect(s.score).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
  });

  it('similar name and same DOB is a match', () => {
    const s = scoreCandidate({ fullName: 'Aasha Raman', dateOfBirth: '1990-04-12' }, existing);
    expect(s.reasons).toContain('SIMILAR_NAME_AND_DOB');
    expect(s.score).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
  });

  it('same phone but different person (family) is below threshold', () => {
    const s = scoreCandidate({ fullName: 'Vikram Raman', dateOfBirth: '1962-01-01', phone: '+919876543210' }, existing);
    expect(s.reasons).toEqual(['SAME_PHONE']);
    expect(s.score).toBeLessThan(DUPLICATE_THRESHOLD);
  });

  it('same phone and similar name is a match', () => {
    const s = scoreCandidate({ fullName: 'Asha R', dateOfBirth: '1991-01-01', phone: '+919876543210' }, existing);
    expect(s.score).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
  });

  it('same email is a match', () => {
    const s = scoreCandidate({ fullName: 'Someone Else', dateOfBirth: '2000-01-01', email: 'asha@example.com' }, existing);
    expect(s.reasons).toContain('SAME_EMAIL');
    expect(s.score).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
  });

  it('same DOB alone is not a match', () => {
    const s = scoreCandidate({ fullName: 'Vikram Sethu', dateOfBirth: '1990-04-12' }, existing);
    expect(s.score).toBeLessThan(DUPLICATE_THRESHOLD);
  });

  it('similar name with different DOB and no contact is not a match', () => {
    expect(scoreCandidate({ fullName: 'Asha Raman', dateOfBirth: '1985-01-01' }, existing).score).toBe(0);
  });

  it('every signal together is capped at 1', () => {
    expect(scoreCandidate({ fullName: 'Asha Raman', dateOfBirth: '1990-04-12', phone: '+919876543210', email: 'asha@example.com' }, existing).score).toBe(1);
  });
});
