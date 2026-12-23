import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, type NotificationChannel } from '@lumio/db';
import { maskEmail, maskPhone } from '@lumio/shared-utils';
import type { NotificationPreferencesInput, NotificationTemplateInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { OutboundVoiceProvider, SmsProvider, WhatsAppProvider, type ChannelSendResult } from './channels';
import { EmailProvider, type EmailAttachment } from './email.provider';
import { DEFAULT_TEMPLATES, render, TEXT_EVENTS, VOICE_EVENTS, type TemplateVars } from './templates';

/** Minutes to wait before attempt 2, 3, 4, 5; after the 5th failure the delivery is FAILED. */
export const BACKOFF_MINUTES = [1, 5, 30, 120];
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

export interface OutboxEvent {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  hospitalId: string | null;
  payload: Prisma.JsonValue;
}

/** Details for the patient's email only (never the portal list, SMS or WhatsApp): short lines and PDF copies. */
export interface EmailContent {
  lines: string[];
  attachments: EmailAttachment[];
  /** True when something was left out because of its size. */
  omitted: boolean;
}
export type EmailContentSource = (ev: OutboxEvent, patientId: string) => Promise<EmailContent>;

interface Recipient {
  patientId: string;
  hospitalId: string | null;
  eventType: string;
  vars: TemplateVars;
  link: string;
}

const CONSENT_FOR: Partial<Record<NotificationChannel, 'COMMUNICATION_SMS' | 'COMMUNICATION_WHATSAPP' | 'COMMUNICATION_VOICE' | 'COMMUNICATION_EMAIL'>> = {
  SMS: 'COMMUNICATION_SMS',
  WHATSAPP: 'COMMUNICATION_WHATSAPP',
  VOICE: 'COMMUNICATION_VOICE',
};

const rupees = (v: Prisma.Decimal | number | string) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Patient notifications. Every patient-facing event becomes one Notification (deduplicated by the event id),
 * shown in the portal at once and delivered on other channels by the delivery worker with retries.
 * SMS, WhatsApp and portal messages never carry clinical details. The email may also carry the documents
 * themselves (EMAIL_PATIENT_DOCUMENTS), added when it is sent and never stored with the notification.
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
    private readonly email: EmailProvider,
    private readonly sms: SmsProvider,
    private readonly whatsapp: WhatsAppProvider,
    private readonly voice: OutboundVoiceProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private emailContent: EmailContentSource | null = null;
  /** The documents module supplies what an email may carry; it depends on this module, not the reverse. */
  setEmailContentSource(source: EmailContentSource) {
    this.emailContent = source;
  }

  // ───────────────────────── Fan-out ─────────────────────────

  /** Creates the notifications an event calls for. Safe to repeat: a second run creates nothing. */
  async fromEvent(ev: OutboxEvent): Promise<number> {
    const recipients = await this.resolve(ev);
    let created = 0;
    for (const r of recipients) if (await this.create(r, ev.id)) created++;
    return created;
  }

  private async resolve(ev: OutboxEvent): Promise<Recipient[]> {
    const p = (ev.payload && typeof ev.payload === 'object' && !Array.isArray(ev.payload) ? ev.payload : {}) as Record<string, unknown>;
    const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
    const one = async (patientId: string | undefined, eventType: string, link: string, vars: TemplateVars = {}) =>
      patientId && ev.hospitalId ? [{ patientId, hospitalId: ev.hospitalId, eventType, link, vars: { ...(await this.hospitalVars(ev.hospitalId)), ...vars } }] : [];

    switch (ev.eventType) {
      case 'appointment.created':
        // A walk-in is at the desk; the token arrives with the check-in message instead.
        if (s('source') === 'WALK_IN') return [];
        return this.appointmentRecipient(ev.aggregateId, ev.eventType);
      case 'appointment.cancelled':
      case 'appointment.rescheduled':
        return this.appointmentRecipient(ev.aggregateId, ev.eventType);
      case 'patient.checked_in': {
        const r = await this.appointmentRecipient(ev.aggregateId, ev.eventType);
        return r.map((x) => ({ ...x, vars: { ...x.vars, tokenNumber: p.tokenNumber != null ? String(p.tokenNumber) : undefined } }));
      }
      case 'doctor.schedule_changed': {
        const ids = Array.isArray(p.affectedAppointmentIds) ? (p.affectedAppointmentIds.filter((x) => typeof x === 'string') as string[]) : [];
        const out: Recipient[] = [];
        for (const id of ids) out.push(...(await this.appointmentRecipient(id, 'appointment.schedule_affected')));
        return out;
      }
      case 'lab.order.created': {
        const o = await this.prisma.labOrder.findUnique({ where: { id: ev.aggregateId }, select: { patientId: true, orderNumber: true, orderedBy: { select: { user: { select: { fullName: true } } } } } });
        return one(o?.patientId, ev.eventType, '/patient/reports', { reference: o?.orderNumber, doctorName: o?.orderedBy.user.fullName });
      }
      case 'radiology.order.created':
      case 'radiology.order.scheduled': {
        const o = await this.prisma.radiologyOrder.findUnique({ where: { id: ev.aggregateId }, select: { patientId: true, orderNumber: true, hospital: { select: { timezone: true } }, orderedBy: { select: { user: { select: { fullName: true } } } } } });
        const at = s('scheduledAt');
        return one(o?.patientId, ev.eventType, '/patient/reports', { reference: o?.orderNumber, doctorName: o?.orderedBy.user.fullName, ...(o && at ? this.when(new Date(at), o.hospital.timezone) : {}) });
      }
      case 'consultation.finalized': {
        const c = await this.prisma.consultation.findUnique({ where: { id: ev.aggregateId }, select: { patientId: true, releasedToPatient: true, doctor: { select: { user: { select: { fullName: true } } } } } });
        // The doctor chose not to share the summary: say nothing about it.
        return c?.releasedToPatient ? one(c.patientId, ev.eventType, '/patient/records', { doctorName: c.doctor.user.fullName }) : [];
      }
      case 'pharmacy.token.created':
        return one(s('patientId'), ev.eventType, '/patient/medicines', { tokenNumber: p.token != null ? String(p.token) : undefined });
      case 'pharmacy.dispensed': {
        const d = await this.prisma.dispensation.findUnique({ where: { id: ev.aggregateId }, select: { patientId: true, dispenseNumber: true } });
        return one(d?.patientId, ev.eventType, '/patient/medicines', { reference: d?.dispenseNumber });
      }
      case 'lab.report.released':
        return one(s('patientId'), ev.eventType, '/patient/reports', { reference: s('reportNumber') });
      case 'radiology.report.verified':
        return one(s('patientId'), 'radiology.report.released', '/patient/reports', { reference: s('reportNumber') });
      case 'prescription.created':
        return one(s('patientId'), ev.eventType, '/patient/records');
      case 'pharmacy.medicine.ready':
        return one(s('patientId'), ev.eventType, '/patient/medicines', { tokenNumber: p.token != null ? String(p.token) : undefined });
      case 'billing.invoice.created': {
        const i = await this.prisma.invoice.findUnique({ where: { id: ev.aggregateId }, select: { invoiceNumber: true, patientId: true } });
        return one(i?.patientId, ev.eventType, '/patient/bills', { reference: i?.invoiceNumber });
      }
      case 'billing.payment.received': {
        const pay = await this.prisma.payment.findUnique({ where: { id: s('paymentId') ?? '00000000-0000-0000-0000-000000000000' }, select: { receiptNumber: true, amount: true, patientId: true } });
        return one(pay?.patientId, ev.eventType, '/patient/bills', { reference: pay?.receiptNumber, amount: pay ? rupees(pay.amount) : undefined });
      }
      case 'billing.refund.completed': {
        const r = await this.prisma.refund.findUnique({ where: { id: s('refundId') ?? '00000000-0000-0000-0000-000000000000' }, select: { refundNumber: true, amount: true, invoice: { select: { patientId: true } } } });
        return one(r?.invoice.patientId, ev.eventType, '/patient/bills', { reference: r?.refundNumber, amount: r ? rupees(r.amount) : undefined });
      }
      case 'admission.created': {
        if (!s('visitId')) return [];
        const a = await this.prisma.admission.findUnique({ where: { id: s('admissionId') ?? ev.aggregateId }, select: { admissionNumber: true, patientId: true } });
        return one(a?.patientId, ev.eventType, '/patient/stays', { reference: a?.admissionNumber });
      }
      case 'patient.discharged':
      case 'discharge_summary.released':
        return one(s('patientId'), ev.eventType, '/patient/stays');
      default:
        return [];
    }
  }

  private async appointmentRecipient(appointmentId: string, eventType: string): Promise<Recipient[]> {
    const a = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { appointmentNumber: true, startAt: true, patientId: true, hospitalId: true, doctor: { select: { user: { select: { fullName: true } } } } },
    });
    if (!a) return [];
    const h = await this.hospitalVars(a.hospitalId);
    return [{ patientId: a.patientId, hospitalId: a.hospitalId, eventType, link: '/patient/appointments', vars: { ...h, ...this.when(a.startAt, h.tz), reference: a.appointmentNumber, doctorName: a.doctor.user.fullName } }];
  }

  private async hospitalVars(hospitalId: string): Promise<TemplateVars & { tz: string }> {
    const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { name: true, phone: true, timezone: true } });
    return { hospitalName: h.name, hospitalPhone: h.phone ?? undefined, tz: h.timezone };
  }

  private when(at: Date, tz: string) {
    return {
      date: new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: tz }).format(at),
      time: new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(at),
    };
  }

  /** One notification and its deliveries. Returns null if it already exists or the patient cannot receive it. */
  async create(r: Recipient, dedupeKey: string): Promise<string | null> {
    const patient = await this.prisma.patient.findUnique({
      where: { id: r.patientId },
      select: {
        status: true,
        fullName: true,
        contacts: { where: { type: { in: ['PHONE', 'EMAIL'] } }, select: { type: true, normalizedValue: true, isPrimary: true } },
        portalAccount: { select: { user: { select: { email: true } } } },
        consents: { where: { status: 'GRANTED' }, select: { type: true } },
        notificationPreferences: { select: { channel: true, enabled: true } },
      },
    });
    if (!patient || patient.status === 'MERGED' || patient.status === 'DECEASED') return null;
    const { tz: _tz, ...hv } = r.vars as TemplateVars & { tz?: string };
    const vars: TemplateVars = { ...hv, patientFirstName: patient.fullName.split(/\s+/)[0], portalUrl: `${this.config.PUBLIC_PORTAL_URL.replace(/\/$/, '')}${r.link}` };
    const tpl = await this.template(r.hospitalId, r.eventType, 'PORTAL');
    const title = render(tpl.subject ?? tpl.title, vars);
    const body = render(tpl.body, vars);

    const pref = (c: NotificationChannel) => patient.notificationPreferences.find((x) => x.channel === c)?.enabled ?? true;
    const consent = (c: NotificationChannel) => !CONSENT_FOR[c] || patient.consents.some((x) => x.type === CONSENT_FOR[c]);
    const email = this.emailOf(patient);
    const phone = this.phoneOf(patient);
    const voiceOn = VOICE_EVENTS.has(r.eventType) && r.hospitalId
      ? Boolean(await this.prisma.voiceAgentConfiguration.findFirst({ where: { hospitalId: r.hospitalId, enabled: true, outboundRemindersEnabled: true }, select: { id: true } }))
      : false;

    const now = new Date();
    const deliveries: Prisma.NotificationDeliveryCreateWithoutNotificationInput[] = [{ channel: 'PORTAL', status: 'SENT', sentAt: now, attempts: 1 }];
    if (email && pref('EMAIL')) deliveries.push({ channel: 'EMAIL', destination: maskEmail(email) });
    if (phone && TEXT_EVENTS.has(r.eventType)) {
      for (const c of ['SMS', 'WHATSAPP'] as const) if (pref(c) && consent(c)) deliveries.push({ channel: c, destination: maskPhone(phone) });
    }
    if (phone && voiceOn && pref('VOICE') && consent('VOICE')) deliveries.push({ channel: 'VOICE', destination: maskPhone(phone) });

    try {
      const n = await this.prisma.notification.create({
        data: { dedupeKey, patientId: r.patientId, hospitalId: r.hospitalId, eventType: r.eventType, title, body, link: r.link, vars: vars as Prisma.InputJsonValue, deliveries: { create: deliveries } },
        select: { id: true },
      });
      this.realtime.notifyPatient(r.patientId, n.id);
      return n.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  private emailOf(p: { contacts: Array<{ type: string; normalizedValue: string; isPrimary: boolean }>; portalAccount: { user: { email: string } } | null }) {
    const c = p.contacts.filter((x) => x.type === 'EMAIL').sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))[0];
    return c?.normalizedValue ?? p.portalAccount?.user.email ?? null;
  }

  private phoneOf(p: { contacts: Array<{ type: string; normalizedValue: string; isPrimary: boolean }> }) {
    return p.contacts.filter((x) => x.type === 'PHONE').sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))[0]?.normalizedValue ?? null;
  }

  /** Hospital override, then the platform default row, then the built-in wording. */
  private async template(hospitalId: string | null, eventType: string, channel: NotificationChannel): Promise<{ title: string; subject?: string; body: string; overridden: boolean; provider?: { id: string; language?: string; params: string[] } }> {
    const rows = await this.prisma.notificationTemplate.findMany({
      where: { eventType, channel, isActive: true, OR: [{ hospitalId: null }, ...(hospitalId ? [{ hospitalId }] : [])] },
      select: { hospitalId: true, subject: true, body: true, providerTemplateId: true, providerLanguage: true, providerParams: true },
    });
    const row = rows.find((x) => x.hospitalId) ?? rows.find((x) => !x.hospitalId);
    const def = DEFAULT_TEMPLATES[eventType] ?? { title: 'Update from your hospital', body: 'There is an update in your patient portal.' };
    const provider = row?.providerTemplateId ? { id: row.providerTemplateId, language: row.providerLanguage ?? undefined, params: row.providerParams } : undefined;
    return row ? { title: def.title, subject: row.subject ?? undefined, body: row.body, overridden: true, provider } : { ...def, overridden: false };
  }

  // ───────────────────────── Delivery ─────────────────────────

  /** Sends due deliveries. Claims rows with SKIP LOCKED so several workers never send one twice. */
  async deliverDue(limit = 50): Promise<{ sent: number; failed: number; skipped: number; retrying: number }> {
    await this.prisma.$executeRaw`UPDATE notification_deliveries SET status = 'PENDING', "updatedAt" = now() WHERE status = 'SENDING' AND "updatedAt" < now() - interval '10 minutes'`;
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE notification_deliveries SET status = 'SENDING', "updatedAt" = now()
      WHERE id IN (SELECT id FROM notification_deliveries WHERE status = 'PENDING' AND "nextAttemptAt" <= now() ORDER BY "nextAttemptAt" FOR UPDATE SKIP LOCKED LIMIT ${limit})
      RETURNING id`;
    const out = { sent: 0, failed: 0, skipped: 0, retrying: 0 };
    for (const { id } of rows) out[await this.sendOne(id)]++;
    return out;
  }

  /** Reminders have no event behind them, so they carry nothing extra. */
  private async contentFor(eventId: string, patientId: string): Promise<EmailContent> {
    const none: EmailContent = { lines: [], attachments: [], omitted: false };
    if (!this.emailContent || !this.config.EMAIL_PATIENT_DOCUMENTS || !/^[0-9a-f-]{36}$/i.test(eventId)) return none;
    const ev = await this.prisma.transactionalOutbox.findUnique({ where: { id: eventId } });
    return ev ? this.emailContent(ev, patientId) : none;
  }

  private async sendOne(id: string): Promise<'sent' | 'failed' | 'skipped' | 'retrying'> {
    const d = await this.prisma.notificationDelivery.findUniqueOrThrow({
      where: { id },
      include: {
        notification: {
          include: {
            patient: {
              select: {
                contacts: { where: { type: { in: ['PHONE', 'EMAIL'] } }, select: { type: true, normalizedValue: true, isPrimary: true } },
                portalAccount: { select: { user: { select: { email: true } } } },
                consents: { where: { status: 'GRANTED' }, select: { type: true } },
                notificationPreferences: { select: { channel: true, enabled: true } },
              },
            },
          },
        },
      },
    });
    const n = d.notification;
    const pat = n.patient;
    const vars = (n.vars ?? {}) as TemplateVars;
    // Re-check at send time: the patient may have opted out or withdrawn consent since.
    const prefOff = pat.notificationPreferences.some((x) => x.channel === d.channel && !x.enabled);
    const consentGone = CONSENT_FOR[d.channel] && !pat.consents.some((x) => x.type === CONSENT_FOR[d.channel]);
    let result: ChannelSendResult;
    if (prefOff || consentGone) {
      result = { status: 'NOT_CONFIGURED', reason: 'The patient turned this channel off' };
    } else if (d.channel === 'EMAIL') {
      const to = this.emailOf(pat);
      if (!to) result = { status: 'NOT_CONFIGURED', reason: 'No email address on file' };
      else {
        const tpl = await this.template(n.hospitalId, n.eventType, 'EMAIL');
        const subject = tpl.subject ? render(tpl.subject, vars) : n.title;
        const extra = await this.contentFor(n.dedupeKey, n.patientId);
        const details = [
          extra.lines.join('\n'),
          extra.attachments.length ? `Attached: ${extra.attachments.map((a) => a.fileName).join(', ')}` : '',
          extra.omitted ? 'Some files were too large to attach. They are in the patient portal.' : '',
        ].filter(Boolean);
        const text = `${[tpl.overridden ? render(tpl.body, vars) : n.body, ...details].join('\n\n')}\n\nSign in to the patient portal for details: ${vars.portalUrl ?? this.config.PUBLIC_PORTAL_URL}\n\nThis is an automated message from ${vars.hospitalName ?? 'Lumio HMS'}.`;
        const r = await this.email.send({ to, subject, text, html: emailHtml(subject, text, vars.portalUrl), template: `notification:${n.eventType}`, idempotencyKey: d.id, ...(extra.attachments.length ? { attachments: extra.attachments } : {}) });
        if (r.status === 'SENT' && extra.attachments.length) {
          await this.audit.record({ actorType: 'SYSTEM', action: 'document.emailed', entityType: 'Notification', entityId: n.id, hospitalId: n.hospitalId, metadata: { patientId: n.patientId, files: extra.attachments.length } });
        }
        result = r.status === 'SENT' ? r : r.status === 'NOT_CONFIGURED' ? { status: 'NOT_CONFIGURED', reason: 'Email is not configured (RESEND_API_KEY)' } : { status: 'FAILED', error: r.error, retryable: true };
      }
    } else if (d.channel === 'SMS' || d.channel === 'WHATSAPP') {
      const to = this.phoneOf(pat);
      const tpl = await this.template(n.hospitalId, n.eventType, d.channel);
      const text = `${tpl.overridden ? render(tpl.body, vars) : n.body} ${vars.portalUrl ?? ''}`.trim();
      // Only safe template fields fill the provider's variables (the same ones the text may use).
      const template = tpl.provider ? { id: tpl.provider.id, language: tpl.provider.language, params: tpl.provider.params.map((k) => (vars as Record<string, string | undefined>)[k] ?? '') } : undefined;
      result = !to ? { status: 'NOT_CONFIGURED', reason: 'No phone number on file' } : await (d.channel === 'SMS' ? this.sms : this.whatsapp).send({ to, text, template, idempotencyKey: d.id });
    } else if (d.channel === 'VOICE') {
      const to = this.phoneOf(pat);
      result = !to || !n.hospitalId
        ? { status: 'NOT_CONFIGURED', reason: 'No phone number on file' }
        : await this.voice.call({ to, hospitalId: n.hospitalId, purpose: n.eventType as 'appointment.reminder', script: n.body, idempotencyKey: d.id });
    } else {
      result = { status: 'SENT', providerMessageId: 'portal' };
    }

    const attempts = d.attempts + 1;
    if (result.status === 'SENT') {
      await this.prisma.notificationDelivery.update({ where: { id }, data: { status: 'SENT', sentAt: new Date(), attempts, providerMessageId: result.providerMessageId || null, lastError: null } });
      return 'sent';
    }
    if (result.status === 'NOT_CONFIGURED') {
      await this.prisma.notificationDelivery.update({ where: { id }, data: { status: 'SKIPPED', attempts, lastError: result.reason } });
      return 'skipped';
    }
    const give = !result.retryable || attempts >= MAX_ATTEMPTS;
    await this.prisma.notificationDelivery.update({
      where: { id },
      data: give
        ? { status: 'FAILED', attempts, lastError: result.error.slice(0, 300) }
        : { status: 'PENDING', attempts, lastError: result.error.slice(0, 300), nextAttemptAt: new Date(Date.now() + BACKOFF_MINUTES[attempts - 1]! * 60_000) },
    });
    if (give) this.logger.warn({ msg: 'notification delivery failed', deliveryId: id, channel: d.channel, attempts });
    return give ? 'failed' : 'retrying';
  }

  // ───────────────────────── Reminders ─────────────────────────

  /** Day-before appointment reminders and follow-up reminders. Idempotent per appointment / follow-up. */
  async sweepReminders(now = new Date()): Promise<{ appointments: number; followUps: number }> {
    const appts = await this.prisma.appointment.findMany({
      where: { status: { in: ['CONFIRMED', 'PENDING'] }, startAt: { gte: new Date(now.getTime() + 20 * 3600_000), lte: new Date(now.getTime() + 28 * 3600_000) } },
      select: { id: true },
      take: 2000,
    });
    let a = 0;
    for (const x of appts) {
      const rs = await this.appointmentRecipient(x.id, 'appointment.reminder');
      for (const r of rs) if (await this.create(r, `reminder:${x.id}`)) a++;
    }
    const due = await this.prisma.followUp.findMany({
      where: { status: 'PLANNED', appointmentId: null, recommendedDate: { gte: new Date(now.getTime() - 86_400_000), lte: new Date(now.getTime() + 3 * 86_400_000) } },
      select: { id: true, patientId: true, hospitalId: true, recommendedDate: true },
      take: 2000,
    });
    let f = 0;
    for (const x of due) {
      const h = await this.hospitalVars(x.hospitalId);
      const r: Recipient = { patientId: x.patientId, hospitalId: x.hospitalId, eventType: 'followup.reminder', link: '/patient/appointments', vars: { ...h, date: this.when(x.recommendedDate, 'UTC').date } };
      if (await this.create(r, `followup:${x.id}`)) f++;
    }
    return { appointments: a, followUps: f };
  }

  // ───────────────────────── Patient portal ─────────────────────────

  async listForPatient(patientId: string, q: { unread: boolean; limit: number; before?: string }) {
    const where: Prisma.NotificationWhereInput = { patientId, ...(q.unread ? { readAt: null } : {}), ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}) };
    const [rows, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit, include: { hospital: { select: { name: true } } } }),
      this.prisma.notification.count({ where: { patientId, readAt: null } }),
    ]);
    return {
      unread,
      items: rows.map((n) => ({ id: n.id, eventType: n.eventType, title: n.title, body: n.body, link: n.link, hospital: n.hospital?.name ?? null, createdAt: n.createdAt.toISOString(), readAt: n.readAt?.toISOString() ?? null })),
    };
  }

  async markRead(patientId: string, id: string | 'all') {
    const res = await this.prisma.notification.updateMany({ where: { patientId, readAt: null, ...(id === 'all' ? {} : { id }) }, data: { readAt: new Date() } });
    if (id !== 'all' && res.count === 0 && !(await this.prisma.notification.findFirst({ where: { id, patientId }, select: { id: true } }))) throw Errors.notFound('Notification');
    return { marked: res.count };
  }

  async preferences(patientId: string) {
    const [prefs, consents, phone, email] = await Promise.all([
      this.prisma.notificationPreference.findMany({ where: { patientId } }),
      this.prisma.patientConsent.findMany({ where: { patientId, status: 'GRANTED' }, select: { type: true } }),
      this.prisma.patientContact.findFirst({ where: { patientId, type: 'PHONE' }, select: { id: true } }),
      this.prisma.patientContact.findFirst({ where: { patientId, type: 'EMAIL' }, select: { id: true } }),
    ]);
    const portalEmail = await this.prisma.patientPortalAccount.findUnique({ where: { patientId }, select: { id: true } });
    const available: Record<string, { configured: boolean; reachable: boolean }> = {
      EMAIL: { configured: this.email.configured, reachable: Boolean(email || portalEmail) },
      SMS: { configured: this.sms.configured, reachable: Boolean(phone) },
      WHATSAPP: { configured: this.whatsapp.configured, reachable: Boolean(phone) },
      VOICE: { configured: this.voice.configured, reachable: Boolean(phone) },
    };
    return (['EMAIL', 'SMS', 'WHATSAPP', 'VOICE'] as const).map((channel) => {
      const needsConsent = Boolean(CONSENT_FOR[channel]);
      const consented = !needsConsent || consents.some((c) => c.type === CONSENT_FOR[channel]);
      const pref = prefs.find((p) => p.channel === channel)?.enabled ?? true;
      return { channel, enabled: pref && consented, needsConsent, consented, providerConnected: available[channel]!.configured, contactOnFile: available[channel]!.reachable };
    });
  }

  /** Turning SMS/WhatsApp/voice on records the patient's consent; turning it off withdraws it. Audited. */
  async setPreferences(patientId: string, userId: string, input: NotificationPreferencesInput) {
    await this.prisma.$transaction(async (tx) => {
      for (const { channel, enabled } of input.preferences) {
        await tx.notificationPreference.upsert({ where: { patientId_channel: { patientId, channel } }, create: { patientId, channel, enabled }, update: { enabled } });
        const type = CONSENT_FOR[channel];
        if (!type) continue;
        const current = await tx.patientConsent.findFirst({ where: { patientId, type, status: 'GRANTED' } });
        if (enabled && !current) {
          await tx.patientConsent.create({ data: { patientId, type, status: 'GRANTED', version: this.config.CONSENT_TERMS_VERSION, source: 'PORTAL' } });
        } else if (!enabled && current) {
          await tx.patientConsent.updateMany({ where: { patientId, type, status: 'GRANTED' }, data: { status: 'WITHDRAWN', withdrawnAt: new Date() } });
        }
      }
      await this.audit.record({ actorType: 'PATIENT', actorUserId: userId, action: 'notification.preferences_changed', entityType: 'Patient', entityId: patientId, metadata: Object.fromEntries(input.preferences.map((p) => [p.channel, p.enabled])) }, tx);
    });
    return this.preferences(patientId);
  }

  // ───────────────────────── Hospital administration ─────────────────────────

  async deliveries(hospitalId: string, q: { status?: string; channel?: NotificationChannel; from?: string; to?: string; limit: number }) {
    const rows = await this.prisma.notificationDelivery.findMany({
      where: {
        notification: { hospitalId, ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lt: new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000) } : {}) } } : {}) },
        ...(q.status ? { status: q.status as 'SENT' } : {}),
        ...(q.channel ? { channel: q.channel } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
      include: { notification: { select: { eventType: true, createdAt: true, patient: { select: { globalPatientId: true } } } } },
    });
    const counts = await this.prisma.notificationDelivery.groupBy({ by: ['channel', 'status'], where: { notification: { hospitalId } }, _count: { _all: true } });
    return {
      providers: { EMAIL: this.email.configured, SMS: this.sms.configured, WHATSAPP: this.whatsapp.configured, VOICE: this.voice.configured },
      counts: counts.map((c) => ({ channel: c.channel, status: c.status, count: c._count._all })),
      items: rows.map((d) => ({ id: d.id, channel: d.channel, status: d.status, destination: d.destination, attempts: d.attempts, lastError: d.lastError, sentAt: d.sentAt?.toISOString() ?? null, nextAttemptAt: d.status === 'PENDING' ? d.nextAttemptAt.toISOString() : null, eventType: d.notification.eventType, patient: d.notification.patient.globalPatientId, createdAt: d.createdAt.toISOString() })),
    };
  }

  async retry(hospitalId: string, userId: string, id: string) {
    const d = await this.prisma.notificationDelivery.findFirst({ where: { id, notification: { hospitalId } }, select: { status: true } });
    if (!d) throw Errors.notFound('Delivery');
    if (d.status !== 'FAILED') throw Errors.conflict('Only a failed delivery can be retried', 'NOT_FAILED');
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationDelivery.update({ where: { id }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date() } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'notification.delivery_retried', entityType: 'NotificationDelivery', entityId: id, hospitalId, metadata: {} }, tx);
    });
    return { status: 'PENDING' };
  }

  async templates(hospitalId: string) {
    const rows = await this.prisma.notificationTemplate.findMany({ where: { OR: [{ hospitalId }, { hospitalId: null }] }, orderBy: [{ eventType: 'asc' }, { channel: 'asc' }] });
    return Object.entries(DEFAULT_TEMPLATES).map(([eventType, def]) => ({
      eventType,
      default: def,
      overrides: rows.filter((r) => r.eventType === eventType).map((r) => ({ id: r.id, scope: r.hospitalId ? 'hospital' : 'platform', channel: r.channel, subject: r.subject, body: r.body, providerTemplateId: r.providerTemplateId, providerLanguage: r.providerLanguage, providerParams: r.providerParams, isActive: r.isActive, updatedAt: r.updatedAt.toISOString() })),
    }));
  }

  async saveTemplate(hospitalId: string, userId: string, input: NotificationTemplateInput) {
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.notificationTemplate.findFirst({ where: { hospitalId, eventType: input.eventType, channel: input.channel } });
      const data = { subject: input.subject ?? null, body: input.body, isActive: input.isActive, updatedById: userId, providerTemplateId: input.providerTemplateId ?? null, providerLanguage: input.providerLanguage ?? null, providerParams: input.providerParams };
      const t = cur
        ? await tx.notificationTemplate.update({ where: { id: cur.id }, data })
        : await tx.notificationTemplate.create({ data: { ...data, hospitalId, eventType: input.eventType, channel: input.channel } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'notification.template_saved', entityType: 'NotificationTemplate', entityId: t.id, hospitalId, metadata: { eventType: input.eventType, channel: input.channel } }, tx);
      return { id: t.id, eventType: t.eventType, channel: t.channel, subject: t.subject, body: t.body, isActive: t.isActive, providerTemplateId: t.providerTemplateId, providerLanguage: t.providerLanguage, providerParams: t.providerParams };
    });
  }

  async removeTemplate(hospitalId: string, userId: string, id: string) {
    const t = await this.prisma.notificationTemplate.findFirst({ where: { id, hospitalId } });
    if (!t) throw Errors.notFound('Template');
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationTemplate.delete({ where: { id } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'notification.template_removed', entityType: 'NotificationTemplate', entityId: id, hospitalId, metadata: { eventType: t.eventType, channel: t.channel } }, tx);
    });
    return { removed: true };
  }
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function emailHtml(subject: string, text: string, link?: string) {
  const paras = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const button = link ? `<p style="margin:16px 0"><a href="${esc(link)}" style="background:#087F68;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open the patient portal</a></p>` : '';
  return `<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;color:#18252E;background:#F5F7F8;padding:24px"><div style="max-width:520px;margin:auto;background:#fff;border:1px solid #E3E9EC;border-radius:8px;padding:24px"><h1 style="font-size:18px;color:#172B3A;margin:0 0 16px">${esc(subject)}</h1>${paras}${button}</div></body></html>`;
}
