/**
 * Duplicate-candidate scoring. Never merges anything: it only tells staff which existing records
 * might be the same person, with reasons, so a human decides (see PatientMergeRequest).
 */

export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b(mr|mrs|ms|miss|dr|master|baby)\b\.?/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** 0..1. Word order and initials are tolerated ("R. Asha" ~ "Asha Raman"). */
export function nameSimilarity(a: string, b: string): number {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const sortedX = x.split(' ').sort().join(' ');
  const sortedY = y.split(' ').sort().join(' ');
  if (sortedX === sortedY) return 0.97;
  const dist = levenshtein(sortedX, sortedY);
  const ratio = 1 - dist / Math.max(sortedX.length, sortedY.length);
  // Token overlap rewards shared names even when one side has extra words. An initial ("K")
  // counts as most of a match for a word starting with that letter ("Kumar"), common in Indian names.
  const tx = [...new Set(x.split(' '))];
  const ty = [...new Set(y.split(' '))];
  const [shorter, longer] = tx.length <= ty.length ? [tx, ty] : [ty, tx];
  let shared = 0;
  for (const t of shorter) {
    if (longer.includes(t)) shared += 1;
    else if (t.length === 1 && longer.some((u) => u.startsWith(t))) shared += 0.8;
    else if (longer.some((u) => u.length === 1 && t.startsWith(u))) shared += 0.8;
  }
  const hasFullWord = shorter.some((t) => t.length > 1 && longer.includes(t));
  const overlap = hasFullWord ? shared / shorter.length : 0;
  return Math.max(ratio, overlap * 0.9);
}

export interface CandidateInput {
  fullName: string;
  dateOfBirth: string;
  phone?: string | null;
  email?: string | null;
}

export interface ExistingPatient {
  id: string;
  fullName: string;
  dateOfBirth: string;
  phones: string[];
  emails: string[];
}

export type DuplicateReason = 'SAME_PHONE' | 'SAME_EMAIL' | 'SAME_NAME_AND_DOB' | 'SIMILAR_NAME_AND_DOB';

export interface DuplicateScore {
  score: number;
  reasons: DuplicateReason[];
}

/**
 * Same phone alone is NOT a duplicate (families share phones); it becomes one with a similar name
 * or the same date of birth. Same email or same name + DOB are strong signals.
 */
export function scoreCandidate(input: CandidateInput, p: ExistingPatient): DuplicateScore {
  const reasons: DuplicateReason[] = [];
  let score = 0;
  const sim = nameSimilarity(input.fullName, p.fullName);
  const sameDob = input.dateOfBirth === p.dateOfBirth;
  const samePhone = !!input.phone && p.phones.includes(input.phone);
  const sameEmail = !!input.email && p.emails.includes(input.email);

  if (sameEmail) {
    reasons.push('SAME_EMAIL');
    score += 0.5;
  }
  if (samePhone) {
    reasons.push('SAME_PHONE');
    score += sim >= 0.6 || sameDob ? 0.4 : 0.1;
  }
  if (sameDob && sim >= 0.95) {
    reasons.push('SAME_NAME_AND_DOB');
    score += 0.6;
  } else if (sameDob && sim >= 0.75) {
    reasons.push('SIMILAR_NAME_AND_DOB');
    score += 0.4;
  }
  return { score: Math.min(1, Math.round(score * 100) / 100), reasons };
}

export const DUPLICATE_THRESHOLD = 0.4;
