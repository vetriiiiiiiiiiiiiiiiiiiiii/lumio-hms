/**
 * Human-readable business identifiers, e.g. LUM-P-000001.
 * Numbers come from PostgreSQL sequences (never from application counters), so they are unique
 * under concurrency. This module only formats and parses them.
 */
export const READABLE_ID_KINDS = {
  PATIENT: 'P',
  VISIT: 'V',
  APPOINTMENT: 'A',
  INVOICE: 'INV',
  ADMISSION: 'ADM',
  LAB_REPORT: 'LR',
  RADIOLOGY_REPORT: 'RR',
  PHARMACY_TOKEN: 'PT',
  PRESCRIPTION: 'RX',
  LAB_ORDER: 'LO',
  LAB_SAMPLE: 'SMP',
  RADIOLOGY_ORDER: 'RO',
  GOODS_RECEIPT: 'GRN',
  STOCK_TRANSFER: 'TRF',
  PAYMENT_RECEIPT: 'RCP',
  REFUND: 'REF',
  STAFF: 'S',
  VOICE_CALL: 'CALL',
} as const;

export type ReadableIdKind = keyof typeof READABLE_ID_KINDS;

const PREFIX = 'LUM';
const MIN_DIGITS = 6;

export function formatReadableId(kind: ReadableIdKind, value: number | bigint): string {
  const n = BigInt(value);
  if (n <= 0n) throw new RangeError('Readable id sequence values start at 1');
  return `${PREFIX}-${READABLE_ID_KINDS[kind]}-${n.toString().padStart(MIN_DIGITS, '0')}`;
}

export function parseReadableId(id: string): { kind: ReadableIdKind; value: bigint } | null {
  const m = /^LUM-([A-Z]{1,3})-(\d{6,})$/.exec(id.trim().toUpperCase());
  if (!m) return null;
  const entry = Object.entries(READABLE_ID_KINDS).find(([, code]) => code === m[1]);
  if (!entry) return null;
  return { kind: entry[0] as ReadableIdKind, value: BigInt(m[2]!) };
}
