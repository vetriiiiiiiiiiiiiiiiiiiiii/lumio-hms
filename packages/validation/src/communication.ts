import { z } from 'zod';
import { birthDateSchema, isoDateSchema, personNameSchema, phoneSchema, uuid } from './common';
import { genderSchema } from './patients';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const bool = z.enum(['true', 'false']).optional().transform((v) => v === 'true');

// ───────────── Notifications ─────────────

export const notificationChannels = ['PORTAL', 'EMAIL', 'SMS', 'WHATSAPP', 'VOICE'] as const;
export const notificationChannelSchema = z.enum(notificationChannels);

/** Events that produce a patient notification. Wording lives in templates; details stay in the portal. */
export const notifiableEvents = [
  'appointment.created',
  'appointment.cancelled',
  'appointment.rescheduled',
  'appointment.reminder',
  'appointment.schedule_affected',
  'patient.checked_in',
  'lab.order.created',
  'lab.report.released',
  'radiology.order.created',
  'radiology.order.scheduled',
  'radiology.report.released',
  'consultation.finalized',
  'prescription.created',
  'pharmacy.token.created',
  'pharmacy.medicine.ready',
  'pharmacy.dispensed',
  'billing.invoice.created',
  'billing.payment.received',
  'billing.refund.completed',
  'admission.created',
  'patient.discharged',
  'discharge_summary.released',
  'followup.reminder',
] as const;
export const notifiableEventSchema = z.enum(notifiableEvents);

export const notificationListSchema = z.object({
  unread: bool,
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.iso.datetime({ offset: true }).optional(),
});

export const notificationPreferencesSchema = z.object({
  preferences: z
    .array(z.object({ channel: z.enum(['EMAIL', 'SMS', 'WHATSAPP', 'VOICE']), enabled: z.boolean() }))
    .min(1)
    .max(4)
    .refine((a) => new Set(a.map((p) => p.channel)).size === a.length, 'Each channel once'),
});
export type NotificationPreferencesInput = z.output<typeof notificationPreferencesSchema>;

/** Placeholders a template may use. Anything else is rejected so templates cannot pull in clinical data. */
export const templatePlaceholders = ['patientFirstName', 'hospitalName', 'hospitalPhone', 'reference', 'date', 'time', 'doctorName', 'tokenNumber', 'amount', 'portalUrl'] as const;
const placeholderCheck = (v: string) => [...v.matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)].every((m) => (templatePlaceholders as readonly string[]).includes(m[1]!));

export const notificationTemplateSchema = z
  .object({
    eventType: notifiableEventSchema,
    channel: notificationChannelSchema,
    subject: optText(150),
    body: text(1000).min(5),
    /** SMS: DLT-approved MSG91 template id. WhatsApp: approved template name. */
    providerTemplateId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,100}$/, 'Letters, digits, _ and - only').optional(),
    providerLanguage: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'A language code such as en, ta or en_US').optional(),
    /** Which safe values fill the provider template's variables, in order. */
    providerParams: z.array(z.enum(templatePlaceholders)).max(10).default([]),
    isActive: z.boolean().default(true),
  })
  .refine((v) => placeholderCheck(v.body) && (!v.subject || placeholderCheck(v.subject)), {
    message: `Only these placeholders are allowed: ${templatePlaceholders.join(', ')}`,
    path: ['body'],
  })
  .refine((v) => v.channel !== 'SMS' || v.body.length <= 320, { message: 'Keep SMS under 320 characters', path: ['body'] });
export type NotificationTemplateInput = z.output<typeof notificationTemplateSchema>;

export const deliveryListSchema = z.object({
  status: z.enum(['PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED']).optional(),
  channel: notificationChannelSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

/** Missed-event recovery for live screens: events after a cursor, for topics the user may see. */
export const liveTopics = ['appointments', 'clinical', 'lab', 'radiology', 'pharmacy', 'inventory', 'billing', 'ipd', 'voice'] as const;
export const liveEventsQuerySchema = z.object({
  after: z.string().trim().max(80).optional(),
  topics: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((t) => t.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(liveTopics)).optional()),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

// ───────────── AI voice receptionist ─────────────

export const voiceLanguages = ['en', 'ta'] as const;
export const voiceLanguageSchema = z.enum(voiceLanguages);
const e164 = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +914412345678');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const voiceConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    phoneNumber: e164.nullable().optional(),
    languages: z.array(voiceLanguageSchema).min(1).max(2).optional(),
    workingHours: z
      .array(z.object({ day: z.number().int().min(0).max(6), open: hhmm, close: hhmm }).refine((h) => h.open < h.close, 'Opening must be before closing'))
      .max(14)
      .optional(),
    transferNumber: e164.nullable().optional(),
    emergencyNumber: z.string().trim().regex(/^\+?\d{3,15}$/).optional(),
    greeting: text(300).nullable().optional(),
    recordCalls: z.boolean().optional(),
    keepTranscripts: z.boolean().optional(),
    transcriptRetentionDays: z.number().int().min(1).max(365).optional(),
    recordingRetentionDays: z.number().int().min(1).max(365).optional(),
    outboundRemindersEnabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export type VoiceConfigInput = z.output<typeof voiceConfigSchema>;

export const voiceFaqSchema = z.object({
  language: voiceLanguageSchema.default('en'),
  question: text(200).min(5),
  answer: text(800).min(5),
  isActive: z.boolean().default(true),
});
export const voiceFaqUpdateSchema = z
  .object({ question: text(200).min(5).optional(), answer: text(800).min(5).optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const voiceCallListSchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  outcome: z.enum(['BOOKED', 'RESCHEDULED', 'CANCELLED', 'INFORMATION', 'TRANSFERRED', 'EMERGENCY_ESCALATED', 'NO_ACTION', 'FAILED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const voiceAnalyticsSchema = z.object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() });

// Voice bridge (the media server that connects telephony, speech and the language model).
export const voiceCallStartSchema = z.object({
  hospitalId: uuid,
  provider: z.string().trim().min(2).max(40).regex(/^[a-z0-9_-]+$/),
  providerCallId: z.string().trim().min(1).max(120),
  direction: z.enum(['INBOUND', 'OUTBOUND']).default('INBOUND'),
  callerNumber: phoneSchema.optional(),
  language: voiceLanguageSchema.default('en'),
});
export const voiceCallEndSchema = z.object({
  status: z.enum(['COMPLETED', 'FAILED', 'ABANDONED']).default('COMPLETED'),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  costPaise: z.number().int().min(0).max(10_000_000).optional(),
  errorCode: optText(60),
});
export const voiceTranscriptSchema = z.object({
  seq: z.number().int().min(0).max(100_000),
  speaker: z.enum(['caller', 'agent']),
  text: text(2000).min(1),
});
export const voiceConsentSchema = z.object({ type: z.enum(['RECORDING', 'TRANSCRIPT']), granted: z.boolean() });
export const voiceScreenSchema = z.object({ text: text(2000).min(1) });
export const voiceTransferSchema = z.object({
  reason: z.enum(['CALLER_REQUEST', 'NOT_UNDERSTOOD', 'BOOKING_FAILED', 'COMPLAINT', 'ACCOUNT_HELP', 'EXCEPTION', 'EMERGENCY']),
  note: optText(300),
});

/** The only actions the AI may take. Each is validated and logged; there is no other path to data. */
export const voiceToolSchemas = {
  get_hospital_info: z.object({}),
  search_departments: z.object({ query: optText(80) }),
  search_doctors: z.object({ departmentId: uuid.optional(), query: optText(80) }),
  get_available_slots: z.object({ doctorStaffId: uuid, date: isoDateSchema }),
  find_patient: z.object({ phone: phoneSchema, dateOfBirth: birthDateSchema }),
  register_patient: z.object({ fullName: personNameSchema, dateOfBirth: birthDateSchema, gender: genderSchema.optional(), phone: phoneSchema, consentConfirmed: z.literal(true) }),
  create_appointment: z.object({
    patientId: uuid,
    doctorStaffId: uuid,
    startAt: z.iso.datetime({ offset: true }),
    reason: optText(300),
    /** The caller heard the details read back and said yes. Without it nothing is booked. */
    callerConfirmed: z.literal(true, { message: 'Read the details back and get a yes first' }),
  }),
  check_appointments: z.object({ patientId: uuid }),
  reschedule_appointment: z.object({ patientId: uuid, appointmentId: uuid, startAt: z.iso.datetime({ offset: true }), callerConfirmed: z.literal(true) }),
  cancel_appointment: z.object({ patientId: uuid, appointmentId: uuid, callerConfirmed: z.literal(true) }),
  get_faqs: z.object({ query: optText(120) }),
} as const;
export type VoiceToolName = keyof typeof voiceToolSchemas;
export const voiceToolNames = Object.keys(voiceToolSchemas) as VoiceToolName[];
