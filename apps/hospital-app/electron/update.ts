/** True when `candidate` (e.g. "0.3.0") is a newer semantic version than `current`. Pre-releases count as older than the release. */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => {
    const [core = '', pre] = v.trim().replace(/^v/, '').split('-', 2);
    const nums = core.split('.').map((x) => Number.parseInt(x, 10));
    if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    return { nums, pre: pre ?? null };
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a.nums[i]! !== b.nums[i]!) return a.nums[i]! > b.nums[i]!;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true; // 1.0.0 > 1.0.0-beta
  if (b.pre === null) return false;
  return a.pre > b.pre;
}

/** A file name safe on Windows, macOS and Linux, ending in .pdf. */
export function safePdfName(name: string): string {
  const printable = [...name].filter((ch) => ch.charCodeAt(0) >= 32).join('');
  const base = printable.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'document';
  return `${base}.pdf`;
}
