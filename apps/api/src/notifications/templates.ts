import type { NotificationChannel } from '@lumio/db';

/** Safe values a template may use. Never diagnoses, results, medicines or amounts owed in detail. */
export interface TemplateVars {
  patientFirstName?: string;
  hospitalName?: string;
  hospitalPhone?: string;
  reference?: string;
  date?: string;
  time?: string;
  doctorName?: string;
  tokenNumber?: string;
  amount?: string;
  portalUrl?: string;
}

export interface Template {
  title: string;
  body: string;
}

/**
 * Built-in wording. PORTAL text also serves EMAIL (as the subject and first paragraph) unless a hospital
 * overrides it. SMS and WhatsApp keep to one or two sentences and always point to the portal for details.
 */
export const DEFAULT_TEMPLATES: Record<string, Template> = {
  'appointment.created': { title: 'Appointment booked', body: 'Appointment {{reference}} for {{patientFirstName}} at {{hospitalName}} is on {{date}} at {{time}} with {{doctorName}}.' },
  'appointment.cancelled': { title: 'Appointment cancelled', body: 'Appointment {{reference}} for {{patientFirstName}} at {{hospitalName}} on {{date}} has been cancelled.' },
  'appointment.rescheduled': { title: 'Appointment moved', body: 'The appointment for {{patientFirstName}} at {{hospitalName}} is now on {{date}} at {{time}} with {{doctorName}} (reference {{reference}}).' },
  'appointment.reminder': { title: 'Appointment tomorrow', body: 'Reminder: appointment {{reference}} for {{patientFirstName}} at {{hospitalName}} is on {{date}} at {{time}} with {{doctorName}}.' },
  'appointment.schedule_affected': { title: 'Please check your appointment', body: 'The doctor’s schedule changed for {{date}}. Your appointment {{reference}} at {{hospitalName}} may be affected; please check the portal or call {{hospitalPhone}}.' },
  'patient.checked_in': { title: 'You are checked in', body: 'You are checked in at {{hospitalName}}. Your token number is {{tokenNumber}}.' },
  'lab.order.created': { title: 'Lab tests ordered', body: '{{doctorName}} ordered lab tests for {{patientFirstName}} at {{hospitalName}} (order {{reference}}). Please go to the laboratory to give your sample, then wait to see the doctor again.' },
  'lab.report.released': { title: 'A new report is ready', body: 'A laboratory report for {{patientFirstName}} from {{hospitalName}} is ready. Sign in to the patient portal to view or download it.' },
  'radiology.order.created': { title: 'Scan ordered', body: '{{doctorName}} ordered a scan for {{patientFirstName}} at {{hospitalName}} (order {{reference}}). Please go to the radiology desk.' },
  'radiology.order.scheduled': { title: 'Scan time confirmed', body: 'The scan for {{patientFirstName}} at {{hospitalName}} (order {{reference}}) is on {{date}} at {{time}}.' },
  'radiology.report.released': { title: 'A new report is ready', body: 'A scan report for {{patientFirstName}} from {{hospitalName}} is ready. Sign in to the patient portal to view or download it.' },
  'consultation.finalized': { title: 'Your visit summary', body: 'The visit of {{patientFirstName}} with {{doctorName}} at {{hospitalName}} is complete. The visit summary is in the patient portal.' },
  'prescription.created': { title: 'New prescription', body: 'The doctor at {{hospitalName}} has issued a prescription for {{patientFirstName}}. Sign in to the patient portal to view or download it.' },
  'pharmacy.token.created': { title: 'Your pharmacy token', body: 'The {{hospitalName}} pharmacy has the prescription for {{patientFirstName}}. Your pharmacy token is {{tokenNumber}}.' },
  'pharmacy.medicine.ready': { title: 'Medicines ready', body: 'Your medicines are ready for collection at the {{hospitalName}} pharmacy. Token {{tokenNumber}}.' },
  'pharmacy.dispensed': { title: 'Medicines collected', body: 'Medicines for {{patientFirstName}} were handed over by the {{hospitalName}} pharmacy ({{reference}}).' },
  'billing.invoice.created': { title: 'New bill', body: 'Bill {{reference}} for {{patientFirstName}} from {{hospitalName}} is ready. Sign in to the patient portal to view, download or pay it.' },
  'billing.payment.received': { title: 'Payment received', body: '{{hospitalName}} received a payment of {{amount}} for {{patientFirstName}}. Receipt {{reference}} is in the patient portal.' },
  'billing.refund.completed': { title: 'Refund processed', body: 'A refund of {{amount}} has been processed by {{hospitalName}}. Reference {{reference}}.' },
  'admission.created': { title: 'Admission confirmed', body: 'You have been admitted to {{hospitalName}} ({{reference}}).' },
  'patient.discharged': { title: 'Discharged', body: 'You have been discharged from {{hospitalName}}. Your discharge summary will be in the patient portal once your doctor releases it.' },
  'discharge_summary.released': { title: 'Discharge summary ready', body: 'The discharge summary for {{patientFirstName}} from {{hospitalName}} is ready. Sign in to the patient portal to view or download it.' },
  'followup.reminder': { title: 'Follow-up due', body: 'Your doctor at {{hospitalName}} asked to see you again around {{date}}. Book a follow-up in the patient portal or call {{hospitalPhone}}.' },
};

/** Events worth a text message or call. Everything else goes to the portal and email only. */
/**
 * Also sent by SMS and WhatsApp (to the patient's mobile number, which family profiles share, so each
 * message names the person). Prescriptions, bills, receipts and reports are never sent in the message
 * itself: it says the document is ready and links to the patient portal, where it opens after sign-in.
 */
export const TEXT_EVENTS = new Set([
  'appointment.created', 'appointment.cancelled', 'appointment.rescheduled', 'appointment.reminder', 'appointment.schedule_affected',
  'prescription.created', 'pharmacy.medicine.ready', 'billing.invoice.created', 'billing.payment.received',
  'lab.report.released', 'radiology.report.released', 'discharge_summary.released', 'followup.reminder',
]);
export const VOICE_EVENTS = new Set(['appointment.reminder', 'appointment.schedule_affected', 'followup.reminder']);

export function render(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (_m, k: string) => (vars as Record<string, string | undefined>)[k] ?? '').replace(/\s+([.,])/g, '$1').replace(/ {2,}/g, ' ').trim();
}

export const CHANNEL_ORDER: NotificationChannel[] = ['PORTAL', 'EMAIL', 'SMS', 'WHATSAPP', 'VOICE'];
