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
  'appointment.created': { title: 'Appointment booked', body: 'Your appointment {{reference}} at {{hospitalName}} is on {{date}} at {{time}} with {{doctorName}}.' },
  'appointment.cancelled': { title: 'Appointment cancelled', body: 'Your appointment {{reference}} at {{hospitalName}} on {{date}} has been cancelled.' },
  'appointment.rescheduled': { title: 'Appointment moved', body: 'Your appointment at {{hospitalName}} is now on {{date}} at {{time}} with {{doctorName}} (reference {{reference}}).' },
  'appointment.reminder': { title: 'Appointment tomorrow', body: 'Reminder: your appointment {{reference}} at {{hospitalName}} is on {{date}} at {{time}} with {{doctorName}}.' },
  'appointment.schedule_affected': { title: 'Please check your appointment', body: 'The doctor’s schedule changed for {{date}}. Your appointment {{reference}} at {{hospitalName}} may be affected; please check the portal or call {{hospitalPhone}}.' },
  'patient.checked_in': { title: 'You are checked in', body: 'You are checked in at {{hospitalName}}. Your token number is {{tokenNumber}}.' },
  'lab.report.released': { title: 'A new report is ready', body: 'A laboratory report from {{hospitalName}} is ready. Sign in to the patient portal to view it.' },
  'radiology.report.released': { title: 'A new report is ready', body: 'A scan report from {{hospitalName}} is ready. Sign in to the patient portal to view it.' },
  'prescription.created': { title: 'New prescription', body: 'Your doctor at {{hospitalName}} has issued a prescription. You can see it in the patient portal.' },
  'pharmacy.medicine.ready': { title: 'Medicines ready', body: 'Your medicines are ready for collection at the {{hospitalName}} pharmacy. Token {{tokenNumber}}.' },
  'billing.invoice.created': { title: 'New bill', body: 'A bill {{reference}} from {{hospitalName}} is available in the patient portal.' },
  'billing.payment.received': { title: 'Payment received', body: 'We received your payment of {{amount}} at {{hospitalName}}. Receipt {{reference}}.' },
  'billing.refund.completed': { title: 'Refund processed', body: 'A refund of {{amount}} has been processed by {{hospitalName}}. Reference {{reference}}.' },
  'admission.created': { title: 'Admission confirmed', body: 'You have been admitted to {{hospitalName}} ({{reference}}).' },
  'patient.discharged': { title: 'Discharged', body: 'You have been discharged from {{hospitalName}}. Your discharge summary will be in the patient portal once your doctor releases it.' },
  'discharge_summary.released': { title: 'Discharge summary ready', body: 'Your discharge summary from {{hospitalName}} is ready in the patient portal.' },
  'followup.reminder': { title: 'Follow-up due', body: 'Your doctor at {{hospitalName}} asked to see you again around {{date}}. Book a follow-up in the patient portal or call {{hospitalPhone}}.' },
};

/** Events worth a text message or call. Everything else goes to the portal and email only. */
export const TEXT_EVENTS = new Set(['appointment.created', 'appointment.cancelled', 'appointment.rescheduled', 'appointment.reminder', 'appointment.schedule_affected', 'pharmacy.medicine.ready', 'followup.reminder']);
export const VOICE_EVENTS = new Set(['appointment.reminder', 'appointment.schedule_affected', 'followup.reminder']);

export function render(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (_m, k: string) => (vars as Record<string, string | undefined>)[k] ?? '').replace(/\s+([.,])/g, '$1').replace(/ {2,}/g, ' ').trim();
}

export const CHANNEL_ORDER: NotificationChannel[] = ['PORTAL', 'EMAIL', 'SMS', 'WHATSAPP', 'VOICE'];
