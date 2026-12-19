import { Errors } from '../common/http/app-exception';

export type Sex = 'FEMALE' | 'MALE' | 'OTHER' | 'UNDISCLOSED';
export type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL';

export interface RangeLike {
  sex: Sex | null;
  ageMinYears: number | null;
  ageMaxYears: number | null;
  low: number | null;
  high: number | null;
  criticalLow: number | null;
  criticalHigh: number | null;
  text: string | null;
}

export interface ParameterLike {
  name: string;
  unit: string | null;
  valueType: 'NUMERIC' | 'TEXT' | 'OPTION';
  options: string[];
  normalOptions: string[];
  decimals: number;
}

/** Whole years between birth and the reference instant (sample collection), in UTC dates. */
export function ageInYears(dateOfBirth: Date, at: Date): number {
  let years = at.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday =
    at.getUTCMonth() < dateOfBirth.getUTCMonth() || (at.getUTCMonth() === dateOfBirth.getUTCMonth() && at.getUTCDate() < dateOfBirth.getUTCDate());
  if (beforeBirthday) years -= 1;
  return Math.max(0, years);
}

/**
 * The reference range for this patient: ranges that match sex (or are for any sex) and age
 * [min, max). A sex-specific range beats a general one; an age-specific range beats an open one.
 */
export function pickRange<T extends RangeLike>(ranges: T[], sex: Sex | null, age: number): T | null {
  let best: T | null = null;
  let bestScore = -1;
  for (const r of ranges) {
    if (r.sex && r.sex !== sex) continue;
    if (r.ageMinYears !== null && age < r.ageMinYears) continue;
    if (r.ageMaxYears !== null && age >= r.ageMaxYears) continue;
    const score = (r.sex ? 2 : 0) + (r.ageMinYears !== null || r.ageMaxYears !== null ? 1 : 0);
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

/** Fixed decimals, then trailing zeros after the point removed: 0.60 → 0.6, 13.0 → 13, 200 → 200. */
const fmt = (n: number, decimals: number) => {
  const t = n.toFixed(decimals);
  return t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t;
};

/** Human text for a range, e.g. "13–17", "< 200", "> 40". */
export function rangeText(range: RangeLike | null, decimals: number): string | null {
  if (!range) return null;
  if (range.text) return range.text;
  if (range.low !== null && range.high !== null) return `${fmt(range.low, decimals)}–${fmt(range.high, decimals)}`;
  if (range.high !== null) return `< ${fmt(range.high, decimals)}`;
  if (range.low !== null) return `> ${fmt(range.low, decimals)}`;
  return null;
}

const NUMERIC = /^[-+]?(\d+(\.\d*)?|\.\d+)$/;

export interface Evaluated {
  value: string;
  numericValue: number | null;
  flag: Flag;
}

/**
 * Checks a raw value against the parameter and range and returns the stored value and flag.
 * Critical limits win over low/high. Values outside what the parameter accepts are rejected.
 */
export function evaluate(param: ParameterLike, raw: string, range: RangeLike | null, textAbnormal = false): Evaluated {
  const value = raw.trim();
  if (param.valueType === 'NUMERIC') {
    if (!NUMERIC.test(value)) throw Errors.badRequest(`${param.name}: enter a number`, 'VALUE_NOT_NUMERIC');
    const n = Number(value);
    if (!Number.isFinite(n) || Math.abs(n) >= 1e10) throw Errors.badRequest(`${param.name}: the value is out of range`, 'VALUE_NOT_NUMERIC');
    let flag: Flag = 'NORMAL';
    if (range) {
      if (range.criticalLow !== null && n < range.criticalLow) flag = 'CRITICAL_LOW';
      else if (range.criticalHigh !== null && n > range.criticalHigh) flag = 'CRITICAL_HIGH';
      else if (range.low !== null && n < range.low) flag = 'LOW';
      else if (range.high !== null && n > range.high) flag = 'HIGH';
    }
    return { value, numericValue: n, flag };
  }
  if (param.valueType === 'OPTION') {
    const match = param.options.find((o) => o.toLowerCase() === value.toLowerCase());
    if (!match) throw Errors.badRequest(`${param.name}: choose one of ${param.options.join(', ')}`, 'VALUE_NOT_ALLOWED');
    const abnormal = param.normalOptions.length > 0 && !param.normalOptions.includes(match);
    return { value: match, numericValue: null, flag: abnormal ? 'ABNORMAL' : 'NORMAL' };
  }
  return { value, numericValue: null, flag: textAbnormal ? 'ABNORMAL' : 'NORMAL' };
}

export const isCritical = (f: Flag) => f === 'CRITICAL_LOW' || f === 'CRITICAL_HIGH';
export const isAbnormal = (f: Flag) => f !== 'NORMAL';

const PRIORITY_RANK = { STAT: 0, URGENT: 1, ROUTINE: 2 } as const;
/** STAT before URGENT before ROUTINE, then oldest first. */
export function byPriorityThenAge<T extends { priority: keyof typeof PRIORITY_RANK; createdAt: Date }>(a: T, b: T): number {
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.createdAt.getTime() - b.createdAt.getTime();
}

/**
 * Splits a package price over its tests in proportion to their list prices (in paise), so the
 * order items add up to exactly the package price. The last item takes the rounding remainder.
 */
export function allocatePackagePrice(packagePrice: number, listPrices: number[]): number[] {
  const totalPaise = Math.round(packagePrice * 100);
  const list = listPrices.map((p) => Math.round(p * 100));
  const sum = list.reduce((a, b) => a + b, 0);
  const shares = list.map((p) => (sum === 0 ? Math.floor(totalPaise / list.length) : Math.floor((totalPaise * p) / sum)));
  const used = shares.reduce((a, b) => a + b, 0);
  if (shares.length) shares[shares.length - 1]! += totalPaise - used;
  return shares.map((p) => p / 100);
}
