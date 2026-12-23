import type { BillingService } from '../billing/billing.service';
import type { InvestigationsService } from '../diagnostics/investigations.service';
import type { Block, DocHospital, DocSpec } from './pdf';

/**
 * Turns the patient-facing view of a finalized record into a document layout. The same views feed
 * the patient portal, so a saved PDF never shows more than the patient may see (no staff-only
 * notes, no unreleased results).
 */

type LabView = Awaited<ReturnType<InvestigationsService['portalLabReport']>>;
type RadView = Awaited<ReturnType<InvestigationsService['portalRadiologyReport']>>;
type InvoiceView = Awaited<ReturnType<BillingService['portalInvoice']>>;

export interface Ctx {
  hospital: DocHospital;
  timeZone: string;
  documentId: string;
  generatedAt: Date;
}

export const fmtDate = (iso: string | Date, tz: string) => new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: tz }).format(new Date(iso));
export const fmtDateTime = (iso: string | Date, tz: string) =>
  new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(iso));
/** Dates of birth are calendar dates (YYYY-MM-DD): never shifted by time zone. */
export const fmtDob = (ymd: string) => fmtDate(`${ymd}T12:00:00Z`, 'UTC');
export const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sex = (g: string | null | undefined) => (g ? g.charAt(0) + g.slice(1).toLowerCase() : '—');

const base = (c: Ctx) => ({ hospital: c.hospital, documentId: c.documentId, generatedAt: c.generatedAt, timeZone: c.timeZone });

// ───────────── Prescription ─────────────

export interface PrescriptionData {
  prescriptionNumber: string;
  status: string;
  version: number;
  notes: string | null;
  finalizedAt: string | null;
  createdAt: string;
  prescriber: { fullName: string; specialization: string | null; qualifications: string | null; registrationNumber: string | null; registrationCouncil: string | null };
  items: Array<{ medicineName: string; strength: string | null; form: string | null; dose: string; route: string; frequency: string; durationDays: number | null; quantity: number | null; timing: string | null; instructions: string | null }>;
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  visit: { visitNumber: string } | null;
  allergies: string[];
}

export function prescriptionSpec(p: PrescriptionData, c: Ctx): DocSpec {
  const doctor = [p.prescriber.fullName, p.prescriber.qualifications].filter(Boolean).join(', ');
  const blocks: Block[] = [];
  if (p.allergies.length) blocks.push({ kind: 'notice', tone: 'warning', text: `Recorded allergies: ${p.allergies.join(', ')}` });
  blocks.push({ kind: 'heading', text: 'Medicines' });
  blocks.push({
    kind: 'table',
    columns: [{ label: 'Medicine', width: 3 }, { label: 'Dose', width: 1.3 }, { label: 'Route', width: 1 }, { label: 'Frequency', width: 1.8 }, { label: 'Duration', width: 1 }, { label: 'Qty', width: 0.7, align: 'right' }, { label: 'Instructions', width: 2.4 }],
    rows: p.items.map((i) => [
      [i.medicineName, i.strength, i.form?.toLowerCase()].filter(Boolean).join(' '),
      i.dose,
      i.route.toLowerCase(),
      i.frequency,
      i.durationDays ? `${i.durationDays} day${i.durationDays === 1 ? '' : 's'}` : '—',
      i.quantity === null ? '—' : String(i.quantity),
      [i.timing, i.instructions].filter(Boolean).join('. '),
    ]),
  });
  if (p.notes) blocks.push({ kind: 'heading', text: 'Advice' }, { kind: 'para', text: p.notes });
  const reg = p.prescriber.registrationNumber ? `${p.prescriber.registrationNumber}${p.prescriber.registrationCouncil ? `, ${p.prescriber.registrationCouncil}` : ''}` : null;
  return {
    ...base(c),
    title: 'Prescription',
    number: p.prescriptionNumber,
    status: `${p.status === 'FINALIZED' ? 'Final' : p.status.charAt(0) + p.status.slice(1).toLowerCase()} · version ${p.version}`,
    meta: [['Date', fmtDate(p.finalizedAt ?? p.createdAt, c.timeZone)], ...(p.visit ? ([['Visit', p.visit.visitNumber]] as Array<[string, string]>) : [])],
    patient: [['Patient', p.patient.fullName], ['Patient ID', p.patient.globalPatientId], ['Date of birth', fmtDob(p.patient.dateOfBirth)], ['Sex', sex(p.patient.gender)], ['Doctor', doctor], ['Speciality', p.prescriber.specialization ?? '—']],
    blocks,
    signatures: [
      ['Prescribed by', `${doctor}${p.finalizedAt ? `, ${fmtDateTime(p.finalizedAt, c.timeZone)}` : ''}`],
      ...(reg ? ([['Registration', reg]] as Array<[string, string]>) : []),
    ],
  };
}

// ───────────── Consultation (visit) summary ─────────────

export interface ConsultationData {
  visitNumber: string;
  version: number;
  department: string;
  doctor: string;
  visitedAt: string;
  finalizedAt: string;
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  chiefComplaint: string | null;
  assessment: string | null;
  plan: string | null;
  followUpInstructions: string | null;
  diagnoses: Array<{ description: string; type: string }>;
  followUpDate: string | null;
}

/** The same fields the patient sees in the portal; examination notes and history stay with the hospital. */
export function consultationSpec(d: ConsultationData, c: Ctx): DocSpec {
  const blocks: Block[] = [];
  const section = (heading: string, text: string | null) => { if (text) blocks.push({ kind: 'heading', text: heading }, { kind: 'para', text }); };
  section('Reason for the visit', d.chiefComplaint);
  section('Diagnosis', d.diagnoses.map((x) => `${x.description} (${x.type.toLowerCase()})`).join('\n') || null);
  section('Assessment', d.assessment);
  section('Plan', d.plan);
  section('Instructions for you', d.followUpInstructions);
  section('Next visit', d.followUpDate ? `Around ${fmtDob(d.followUpDate)}` : null);
  return {
    ...base(c),
    title: 'Visit summary',
    number: d.visitNumber,
    status: d.version > 1 ? `Corrected · version ${d.version}` : 'Final',
    meta: [['Visit date', fmtDate(d.visitedAt, c.timeZone)], ['Department', d.department]],
    patient: [['Patient', d.patient.fullName], ['Patient ID', d.patient.globalPatientId], ['Date of birth', fmtDob(d.patient.dateOfBirth)], ['Sex', sex(d.patient.gender)], ['Doctor', d.doctor]],
    blocks,
    signatures: [['Doctor', `${d.doctor}, ${fmtDateTime(d.finalizedAt, c.timeZone)}`]],
  };
}

// ───────────── Laboratory report ─────────────

const FLAG: Record<string, string> = { NORMAL: '', LOW: 'L', HIGH: 'H', ABNORMAL: '*', CRITICAL_LOW: 'LL (critical)', CRITICAL_HIGH: 'HH (critical)' };

export function labSpec(r: LabView, c: Ctx): DocSpec {
  const blocks: Block[] = [];
  const ready = r.tests.filter((t) => t.ready);
  const pending = r.tests.filter((t) => !t.ready);
  for (const t of ready) {
    blocks.push({ kind: 'heading', text: `${t.name}${t.version && t.version > 1 ? ` (corrected, version ${t.version})` : ''}` });
    if (t.underCorrection) blocks.push({ kind: 'notice', tone: 'warning', text: 'The laboratory is reviewing this result; an updated report may follow.' });
    const rows = t.results.map((x) => [x.name, x.value, x.unit ?? '', x.referenceText ?? '', FLAG[x.flag] ?? '', x.comment ?? '']);
    blocks.push({
      kind: 'table',
      columns: [{ label: 'Parameter', width: 2.6 }, { label: 'Result', width: 1.3 }, { label: 'Unit', width: 1 }, { label: 'Reference range', width: 1.8 }, { label: 'Flag', width: 1.1 }, { label: 'Comment', width: 2 }],
      rows,
      boldRows: t.results.map((x, i) => (x.flag !== 'NORMAL' ? i : -1)).filter((i) => i >= 0),
    });
    blocks.push({
      kind: 'para',
      muted: true,
      text: [t.sampleNumber ? `Sample ${t.sampleNumber}` : null, t.collectedAt ? `collected ${fmtDateTime(t.collectedAt, c.timeZone)}` : null, t.verifiedBy ? `verified by ${t.verifiedBy}` : null, t.releasedAt ? `released ${fmtDateTime(t.releasedAt, c.timeZone)}` : null].filter(Boolean).join(' · '),
    });
  }
  if (pending.length) blocks.push({ kind: 'heading', text: 'Not yet reported' }, { kind: 'para', text: pending.map((t) => t.name).join(', ') });
  blocks.push({ kind: 'para', muted: true, text: 'Flags: L/H below/above the reference range; LL/HH critical; * abnormal. Results must be interpreted by a clinician.' });
  const verifiers = [...new Set(ready.map((t) => t.verifiedBy).filter((v): v is string => !!v))];
  return {
    ...base(c),
    title: 'Laboratory report',
    number: r.reportNumber,
    status: pending.length ? `Partial · ${ready.length} of ${r.tests.length} tests reported` : 'Final',
    meta: [['Order', r.orderNumber], ['Ordered', fmtDate(r.orderedAt, c.timeZone)]],
    patient: [['Patient', r.patient.fullName], ['Patient ID', r.patient.globalPatientId], ['Date of birth', fmtDob(r.patient.dateOfBirth)], ['Sex', sex(r.patient.gender)], ['Referred by', r.doctor]],
    blocks,
    signatures: verifiers.length ? [['Verified by', verifiers.join(', ')]] : [],
  };
}

// ───────────── Radiology report ─────────────

export function radiologySpec(r: RadView, c: Ctx): DocSpec {
  const blocks: Block[] = [];
  if (r.report.correctionReason && r.report.version > 1) blocks.push({ kind: 'notice', tone: 'info', text: `Corrected report (version ${r.report.version}): ${r.report.correctionReason}` });
  if (r.underCorrection) blocks.push({ kind: 'notice', tone: 'warning', text: 'The radiologist is reviewing this report; an updated version may follow.' });
  blocks.push({ kind: 'kv', items: [['Examination', r.serviceName], ['Modality', r.modality], ['Performed', r.performedAt ? fmtDateTime(r.performedAt, c.timeZone) : '—']] });
  blocks.push({ kind: 'heading', text: 'Findings' }, { kind: 'para', text: r.report.findings ?? '—' });
  blocks.push({ kind: 'heading', text: 'Impression' }, { kind: 'para', text: r.report.impression ?? '—', bold: true });
  if (r.attachments.length) blocks.push({ kind: 'para', muted: true, text: `Attached files (available in the patient portal): ${r.attachments.map((a) => a.fileName).join(', ')}` });
  return {
    ...base(c),
    title: 'Radiology report',
    number: r.reportNumber ?? r.orderNumber,
    status: `Final · version ${r.report.version}`,
    meta: [['Order', r.orderNumber]],
    patient: [['Patient', r.patient.fullName], ['Patient ID', r.patient.globalPatientId], ['Date of birth', fmtDob(r.patient.dateOfBirth)], ['Sex', sex(r.patient.gender)], ['Referred by', r.doctor]],
    blocks,
    signatures: [['Reported by', r.report.author], ...(r.report.verifiedBy ? ([['Verified by', `${r.report.verifiedBy}${r.report.verifiedAt ? `, ${fmtDateTime(r.report.verifiedAt, c.timeZone)}` : ''}`]] as Array<[string, string]>) : [])],
  };
}

// ───────────── Invoice and receipt ─────────────

export function invoiceSpec(i: InvoiceView, c: Ctx): DocSpec {
  const blocks: Block[] = [];
  if (i.status === 'CANCELLED') blocks.push({ kind: 'notice', tone: 'critical', text: `This invoice was cancelled${i.cancelledAt ? ` on ${fmtDate(i.cancelledAt, c.timeZone)}` : ''}${i.cancelReason ? `: ${i.cancelReason}` : ''}.` });
  blocks.push({
    kind: 'table',
    columns: [{ label: 'Description', width: 4 }, { label: 'Qty', width: 0.7, align: 'right' }, { label: 'Unit price', width: 1.3, align: 'right' }, { label: 'Discount', width: 1.2, align: 'right' }, { label: 'Tax', width: 1.1, align: 'right' }, { label: 'Amount', width: 1.4, align: 'right' }],
    rows: i.items.map((x) => [x.description, String(x.quantity), money(x.unitPrice), x.discount ? money(x.discount) : '—', x.taxAmount ? `${money(x.taxAmount)} (${x.taxRatePercent}%)` : '—', money(x.lineTotal)]),
  });
  blocks.push({
    kind: 'kv',
    items: [
      ['Subtotal', money(i.subtotal)],
      ['Discount', i.discountTotal ? `− ${money(i.discountTotal)}` : '—'],
      ['Tax', money(i.taxTotal)],
      ['Total', money(i.total)],
      ['Paid', money(i.amountPaid)],
      ...(i.amountRefunded ? ([['Refunded', money(i.amountRefunded)]] as Array<[string, string]>) : []),
      ['Balance due', money(i.balance)],
    ],
  });
  if (i.payments.length) {
    blocks.push({ kind: 'heading', text: 'Payments' });
    blocks.push({
      kind: 'table',
      columns: [{ label: 'Receipt', width: 2 }, { label: 'Date', width: 2 }, { label: 'Method', width: 1.4 }, { label: 'Reference', width: 2 }, { label: 'Amount', width: 1.4, align: 'right' }],
      rows: i.payments.map((p) => [p.receiptNumber, fmtDateTime(p.receivedAt, c.timeZone), p.method, p.reference ?? '—', money(p.amount)]),
    });
  }
  if (i.notes) blocks.push({ kind: 'para', muted: true, text: i.notes });
  return {
    ...base(c),
    title: 'Invoice',
    number: i.invoiceNumber,
    status: i.status === 'CANCELLED' ? 'Cancelled' : `Statement as of ${fmtDateTime(c.generatedAt, c.timeZone)}`,
    meta: [['Issued', fmtDate(i.finalizedAt ?? i.createdAt, c.timeZone)], ...(i.visit ? ([['Visit', i.visit.visitNumber]] as Array<[string, string]>) : [])],
    patient: [['Patient', i.patient.fullName], ['Patient ID', i.patient.globalPatientId], ['Status', i.balance > 0 && i.status !== 'CANCELLED' ? 'Payment due' : i.status === 'CANCELLED' ? 'Cancelled' : 'Paid']],
    blocks,
  };
}

export function receiptSpec(i: InvoiceView, paymentId: string, c: Ctx): DocSpec {
  const p = i.payments.find((x) => x.id === paymentId);
  if (!p) throw new Error('payment not on invoice');
  return {
    ...base(c),
    title: 'Payment receipt',
    number: p.receiptNumber,
    status: 'Received',
    meta: [['Date', fmtDateTime(p.receivedAt, c.timeZone)]],
    patient: [['Patient', i.patient.fullName], ['Patient ID', i.patient.globalPatientId], ['Invoice', i.invoiceNumber]],
    blocks: [
      { kind: 'kv', items: [['Amount received', money(p.amount)], ['Method', p.method], ['Reference', p.reference ?? '—'], ['Invoice total', money(i.total)], ['Balance after this payment', money(i.balance)]] },
      { kind: 'para', muted: true, text: 'Thank you. Keep this receipt for your records; refunds are issued against it.' },
    ],
  };
}

// ───────────── Discharge summary ─────────────

export interface DischargeData {
  admissionNumber: string;
  department: string;
  doctor: string;
  admittedAt: string | null;
  dischargedAt: string | null;
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  summary: { finalDiagnosis: string; courseInHospital: string; conditionAtDischarge: string; dischargeMedications: string | null; followUpInstructions: string | null; signedAt: string | null; signedBy: string | null };
}

export function dischargeSpec(d: DischargeData, c: Ctx): DocSpec {
  const s = d.summary;
  const blocks: Block[] = [
    { kind: 'kv', items: [['Department', d.department], ['Admitted', d.admittedAt ? fmtDateTime(d.admittedAt, c.timeZone) : '—'], ['Discharged', d.dischargedAt ? fmtDateTime(d.dischargedAt, c.timeZone) : '—']] },
    { kind: 'heading', text: 'Final diagnosis' },
    { kind: 'para', text: s.finalDiagnosis, bold: true },
    { kind: 'heading', text: 'Course in hospital' },
    { kind: 'para', text: s.courseInHospital },
    { kind: 'heading', text: 'Condition at discharge' },
    { kind: 'para', text: s.conditionAtDischarge },
  ];
  if (s.dischargeMedications) blocks.push({ kind: 'heading', text: 'Medicines to continue' }, { kind: 'para', text: s.dischargeMedications });
  if (s.followUpInstructions) blocks.push({ kind: 'heading', text: 'Follow-up' }, { kind: 'para', text: s.followUpInstructions });
  return {
    ...base(c),
    title: 'Discharge summary',
    number: d.admissionNumber,
    status: 'Final',
    meta: [...(d.dischargedAt ? ([['Discharged', fmtDate(d.dischargedAt, c.timeZone)]] as Array<[string, string]>) : [])],
    patient: [['Patient', d.patient.fullName], ['Patient ID', d.patient.globalPatientId], ['Date of birth', fmtDob(d.patient.dateOfBirth)], ['Sex', sex(d.patient.gender)], ['Attending doctor', d.doctor]],
    blocks,
    signatures: [['Signed by', `${s.signedBy ?? d.doctor}${s.signedAt ? `, ${fmtDateTime(s.signedAt, c.timeZone)}` : ''}`]],
  };
}
