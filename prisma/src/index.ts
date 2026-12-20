import { Prisma, PrismaClient } from '@prisma/client';
import { formatReadableId, type ReadableIdKind } from '@lumio/shared-utils';

export * from '@prisma/client';

/**
 * PostgreSQL sequences backing readable business identifiers. Each is created in a migration.
 * Each sequence is created by the migration that adds its table.
 */
export const READABLE_ID_SEQUENCES: Partial<Record<ReadableIdKind, string>> = {
  PATIENT: 'patient_global_id_seq',
  APPOINTMENT: 'appointment_number_seq',
  VISIT: 'visit_number_seq',
  PRESCRIPTION: 'prescription_number_seq',
  LAB_ORDER: 'lab_order_number_seq',
  LAB_SAMPLE: 'lab_sample_number_seq',
  LAB_REPORT: 'lab_report_number_seq',
  RADIOLOGY_ORDER: 'radiology_order_number_seq',
  RADIOLOGY_REPORT: 'radiology_report_number_seq',
  GOODS_RECEIPT: 'goods_receipt_number_seq',
  STOCK_TRANSFER: 'stock_transfer_number_seq',
  PHARMACY_TOKEN: 'pharmacy_token_seq',
  INVOICE: 'invoice_number_seq',
  PAYMENT_RECEIPT: 'receipt_number_seq',
  REFUND: 'refund_number_seq',
  ADMISSION: 'admission_number_seq',
  VOICE_CALL: 'voice_call_number_seq',
};

type SqlClient = Pick<PrismaClient, '$queryRaw'> | Prisma.TransactionClient;

/** Allocates the next readable id (e.g. LUM-P-000001). Safe under concurrency. */
export async function nextReadableId(db: SqlClient, kind: ReadableIdKind): Promise<string> {
  const seq = READABLE_ID_SEQUENCES[kind];
  if (!seq) throw new Error(`No sequence configured for readable id kind ${kind}`);
  const rows = await db.$queryRaw<{ value: bigint }[]>`SELECT nextval(${seq}::regclass) AS value`;
  const value = rows[0]?.value;
  if (value === undefined) throw new Error(`Sequence ${seq} returned no value`);
  return formatReadableId(kind, value);
}
