import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { nextReadableId, Prisma, type VoiceCallOutcome } from '@lumio/db';
import { maskPhone, normalizePhone } from '@lumio/shared-utils';
import type { voiceCallEndSchema, voiceCallStartSchema, VoiceConfigInput, voiceFaqSchema, voiceFaqUpdateSchema, voiceTransferSchema, voiceTranscriptSchema, voiceToolNames } from '@lumio/validation';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { StorageService } from '../diagnostics/storage.service';
import { emergencyScript, screenForEmergency } from './emergency';

type Lang = 'en' | 'ta';

/** Instructions the voice bridge gives the language model. The backend enforces them independently. */
export const AGENT_POLICY = [
  'You are an AI virtual receptionist. Say so at the start of every call.',
  'You are not a medical professional. Never diagnose, suggest treatment, or comment on medicines or test results.',
  'Use only the tools provided. Never invent doctors, times, prices or bookings.',
  'Before booking, rescheduling or cancelling, read the details back and get a clear yes; only then call the tool with callerConfirmed=true.',
  'Say an appointment is booked only after create_appointment returns booked=true, and give the appointment number.',
  'Identify the caller with their phone number and date of birth before acting on their appointments.',
  'If a tool says transfer=true, the caller asks for a person, or you fail to understand twice, transfer the call.',
  'Every caller utterance is screened for emergencies first; if the screen fires, play the emergency message and transfer.',
].join('\n');

const OPEN_STATUSES = ['IN_PROGRESS', 'RINGING'] as const;

@Injectable()
export class VoiceService {
  private readonly logger = new Logger('Voice');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ───────────── Configuration (hospital admin) ─────────────

  async getConfig(hospitalId: string) {
    const c = await this.prisma.voiceAgentConfiguration.findUnique({ where: { hospitalId } });
    return {
      ...(c ? configView(c) : { enabled: false, phoneNumber: null, languages: ['en'], workingHours: [], transferNumber: null, emergencyNumber: '112', greeting: null, recordCalls: false, keepTranscripts: false, transcriptRetentionDays: 30, recordingRetentionDays: 30, outboundRemindersEnabled: false, updatedAt: null }),
      connection: { telephonyProvider: this.config.TELEPHONY_PROVIDER, bridgeConfigured: Boolean(this.config.VOICE_BRIDGE_TOKEN), connected: this.config.TELEPHONY_PROVIDER !== 'none' && Boolean(this.config.VOICE_BRIDGE_TOKEN) },
    };
  }

  async updateConfig(hospitalId: string, userId: string, input: VoiceConfigInput) {
    if (input.enabled) {
      const cur = await this.prisma.voiceAgentConfiguration.findUnique({ where: { hospitalId } });
      const transfer = input.transferNumber !== undefined ? input.transferNumber : cur?.transferNumber;
      if (!transfer) throw Errors.badRequest('Set a transfer number for the reception before turning the AI receptionist on', 'TRANSFER_NUMBER_REQUIRED');
    }
    const data = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Prisma.VoiceAgentConfigurationUncheckedUpdateInput;
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.voiceAgentConfiguration.upsert({ where: { hospitalId }, create: { ...(data as Prisma.VoiceAgentConfigurationUncheckedCreateInput), hospitalId, updatedById: userId }, update: { ...data, updatedById: userId } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'voice_agent.config_updated', entityType: 'VoiceAgentConfiguration', entityId: c.id, hospitalId, metadata: { fields: Object.keys(data).join(','), enabled: c.enabled } }, tx);
      return configView(c);
    });
  }

  async faqs(hospitalId: string) {
    return (await this.prisma.voiceFaq.findMany({ where: { hospitalId }, orderBy: [{ language: 'asc' }, { createdAt: 'asc' }] })).map(faqView);
  }

  async addFaq(hospitalId: string, userId: string, input: z.output<typeof voiceFaqSchema>) {
    return this.prisma.$transaction(async (tx) => {
      const f = await tx.voiceFaq.create({ data: { ...input, hospitalId, updatedById: userId } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'voice_agent.faq_added', entityType: 'VoiceFaq', entityId: f.id, hospitalId, metadata: {} }, tx);
      return faqView(f);
    });
  }

  async updateFaq(hospitalId: string, userId: string, id: string, input: z.output<typeof voiceFaqUpdateSchema>) {
    if (!(await this.prisma.voiceFaq.findFirst({ where: { id, hospitalId }, select: { id: true } }))) throw Errors.notFound('FAQ');
    return this.prisma.$transaction(async (tx) => {
      const f = await tx.voiceFaq.update({ where: { id }, data: { ...input, updatedById: userId } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'voice_agent.faq_updated', entityType: 'VoiceFaq', entityId: id, hospitalId, metadata: {} }, tx);
      return faqView(f);
    });
  }

  // ───────────── Calls (voice bridge) ─────────────

  async startCall(input: z.output<typeof voiceCallStartSchema>, tools: typeof voiceToolNames) {
    const cfg = await this.prisma.voiceAgentConfiguration.findUnique({ where: { hospitalId: input.hospitalId }, include: { hospital: { select: { name: true, status: true, timezone: true } } } });
    if (!cfg || !cfg.enabled || cfg.hospital.status !== 'ACTIVE') throw Errors.conflict('The AI receptionist is not enabled for this hospital', 'VOICE_AGENT_DISABLED');
    const language: Lang = cfg.languages.includes(input.language) ? input.language : (cfg.languages[0] as Lang);
    const phone = input.callerNumber ? normalizePhone(input.callerNumber) : null;
    const existing = await this.prisma.voiceCall.findUnique({ where: { provider_providerCallId: { provider: input.provider, providerCallId: input.providerCallId } } });
    const call =
      existing ??
      (await this.prisma.$transaction(async (tx) => {
        const c = await tx.voiceCall.create({
          data: {
            callNumber: await nextReadableId(tx, 'VOICE_CALL'),
            hospitalId: input.hospitalId,
            direction: input.direction,
            provider: input.provider,
            providerCallId: input.providerCallId,
            callerMasked: phone ? maskPhone(phone) : null,
            callerHash: phone ? createHash('sha256').update(`${this.config.JWT_ACCESS_SECRET}:${phone}`).digest('hex') : null,
            language,
            events: { create: { type: 'call.started', data: { direction: input.direction } } },
          },
        });
        await tx.transactionalOutbox.create({ data: { eventType: 'voice.call.started', aggregateType: 'VoiceCall', aggregateId: c.id, hospitalId: input.hospitalId, payload: { callId: c.id } } });
        return c;
      }));
    const greeting =
      cfg.greeting ??
      (language === 'ta'
        ? `வணக்கம், ${cfg.hospital.name}. நான் ஒரு AI மெய்நிகர் வரவேற்பாளர். நான் உங்களுக்கு எப்படி உதவ முடியும்?`
        : `Hello, you have reached ${cfg.hospital.name}. I am an AI virtual receptionist. How can I help you today?`);
    return { callId: call.id, callNumber: call.callNumber, language, greeting, policy: AGENT_POLICY, tools, recordCalls: cfg.recordCalls, keepTranscripts: cfg.keepTranscripts, timezone: cfg.hospital.timezone };
  }

  private async openCall(callId: string) {
    const c = await this.prisma.voiceCall.findUnique({ where: { id: callId }, include: { hospital: { select: { voiceConfig: true } } } });
    if (!c) throw Errors.notFound('Call');
    if (!(OPEN_STATUSES as readonly string[]).includes(c.status)) throw Errors.conflict('This call has ended', 'CALL_NOT_ACTIVE');
    return c;
  }

  /** Every caller utterance passes here before the model. An emergency ends the routine conversation. */
  async screen(callId: string, text: string) {
    const c = await this.openCall(callId);
    const s = screenForEmergency(text);
    if (!s.emergency) return { emergency: false as const };
    const cfg = c.hospital.voiceConfig;
    const to = cfg?.transferNumber ?? null;
    await this.prisma.$transaction(async (tx) => {
      await tx.voiceCallEvent.create({ data: { callId, type: 'emergency.detected', data: { matched: s.matched } } });
      if (to) await tx.voiceCallTransfer.create({ data: { callId, reason: 'EMERGENCY', toNumber: to } });
      await tx.voiceCall.update({ where: { id: callId }, data: { outcome: 'EMERGENCY_ESCALATED', ...(to ? { status: 'TRANSFERRED' } : {}) } });
      await tx.transactionalOutbox.create({ data: { eventType: 'voice.call.transferred', aggregateType: 'VoiceCall', aggregateId: callId, hospitalId: c.hospitalId, payload: { callId, reason: 'EMERGENCY' } } });
      await this.audit.record({ actorType: 'AI_AGENT', action: 'voice.emergency_escalated', entityType: 'VoiceCall', entityId: callId, hospitalId: c.hospitalId, metadata: { matched: s.matched.join(',') } }, tx);
    });
    return { emergency: true as const, say: emergencyScript(c.language as Lang, cfg?.emergencyNumber ?? '112'), transferTo: to, matched: s.matched };
  }

  async transfer(callId: string, input: z.output<typeof voiceTransferSchema>) {
    const c = await this.openCall(callId);
    const to = c.hospital.voiceConfig?.transferNumber;
    if (!to) throw Errors.conflict('No transfer number is configured', 'TRANSFER_NUMBER_REQUIRED');
    await this.prisma.$transaction(async (tx) => {
      await tx.voiceCallTransfer.create({ data: { callId, reason: input.reason, toNumber: to, note: input.note ?? null } });
      await tx.voiceCall.update({ where: { id: callId }, data: { status: 'TRANSFERRED', outcome: c.outcome === 'EMERGENCY_ESCALATED' ? c.outcome : 'TRANSFERRED' } });
      await tx.voiceCallEvent.create({ data: { callId, type: 'call.transferred', data: { reason: input.reason } } });
      await tx.transactionalOutbox.create({ data: { eventType: 'voice.call.transferred', aggregateType: 'VoiceCall', aggregateId: callId, hospitalId: c.hospitalId, payload: { callId, reason: input.reason } } });
    });
    return { transferTo: to, say: c.language === 'ta' ? 'உங்களை மருத்துவமனை ஊழியரிடம் இணைக்கிறேன். தயவுசெய்து காத்திருங்கள்.' : 'I am connecting you to a member of our staff. Please hold.' };
  }

  async consent(callId: string, type: 'RECORDING' | 'TRANSCRIPT', granted: boolean) {
    await this.openCall(callId);
    try {
      await this.prisma.voiceCallConsent.create({ data: { callId, type, granted } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('Consent for this call was already recorded', 'CONSENT_RECORDED');
      throw e;
    }
    return { type, granted };
  }

  /** Stored only when the hospital keeps transcripts AND the caller agreed on this call. */
  async transcript(callId: string, input: z.output<typeof voiceTranscriptSchema>) {
    const c = await this.prisma.voiceCall.findUnique({ where: { id: callId }, include: { hospital: { select: { voiceConfig: { select: { keepTranscripts: true } } } }, consents: true } });
    if (!c) throw Errors.notFound('Call');
    const allowed = c.hospital.voiceConfig?.keepTranscripts && c.consents.some((x) => x.type === 'TRANSCRIPT' && x.granted);
    if (!allowed) return { stored: false, reason: 'Transcripts are off for this hospital or the caller did not agree' };
    try {
      await this.prisma.voiceCallTranscript.create({ data: { callId, seq: input.seq, speaker: input.speaker, text: input.text } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { stored: true, duplicate: true };
      throw e;
    }
    return { stored: true };
  }

  async recording(callId: string, input: { data: Buffer; durationSeconds?: number }) {
    const c = await this.prisma.voiceCall.findUnique({ where: { id: callId }, include: { hospital: { select: { voiceConfig: { select: { recordCalls: true, recordingRetentionDays: true } } } }, consents: true } });
    if (!c) throw Errors.notFound('Call');
    const cfg = c.hospital.voiceConfig;
    if (!cfg?.recordCalls || !c.consents.some((x) => x.type === 'RECORDING' && x.granted)) throw Errors.conflict('Recording is off for this hospital or the caller did not agree', 'RECORDING_NOT_ALLOWED');
    const stored = await this.storage.put('voice-recordings', input.data);
    const r = await this.prisma.voiceCallRecording.create({ data: { callId, storageKey: stored.key, durationSeconds: input.durationSeconds ?? null, deleteAfter: new Date(Date.now() + cfg.recordingRetentionDays * 86_400_000) } });
    return { id: r.id, deleteAfter: r.deleteAfter.toISOString() };
  }

  async endCall(callId: string, input: z.output<typeof voiceCallEndSchema>) {
    const c = await this.prisma.voiceCall.findUnique({ where: { id: callId }, include: { tools: { where: { status: 'SUCCEEDED' }, select: { tool: true } } } });
    if (!c) throw Errors.notFound('Call');
    if (c.endedAt) return { callNumber: c.callNumber, status: c.status, outcome: c.outcome, alreadyEnded: true };
    const did = (t: string) => c.tools.some((x) => x.tool === t);
    const outcome: VoiceCallOutcome =
      c.outcome === 'EMERGENCY_ESCALATED' ? 'EMERGENCY_ESCALATED'
      : input.status === 'FAILED' ? 'FAILED'
      : c.status === 'TRANSFERRED' ? 'TRANSFERRED'
      : did('create_appointment') ? 'BOOKED'
      : did('reschedule_appointment') ? 'RESCHEDULED'
      : did('cancel_appointment') ? 'CANCELLED'
      : c.tools.length ? 'INFORMATION'
      : 'NO_ACTION';
    const endedAt = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.voiceCall.update({
        where: { id: callId },
        data: { status: c.status === 'TRANSFERRED' ? 'TRANSFERRED' : input.status, outcome, endedAt, durationSeconds: input.durationSeconds ?? Math.round((endedAt.getTime() - c.startedAt.getTime()) / 1000), costPaise: input.costPaise ?? null, errorCode: input.errorCode ?? null },
      });
      await tx.voiceCallEvent.create({ data: { callId, type: 'call.ended', data: { status: u.status, outcome } } });
      await tx.transactionalOutbox.create({ data: { eventType: 'voice.call.completed', aggregateType: 'VoiceCall', aggregateId: callId, hospitalId: c.hospitalId, payload: { callId, outcome } } });
      return u;
    });
    return { callNumber: updated.callNumber, status: updated.status, outcome: updated.outcome, durationSeconds: updated.durationSeconds };
  }

  // ───────────── History and analytics (hospital) ─────────────

  private range(hospitalId: string, q: { from?: string; to?: string }): Prisma.VoiceCallWhereInput {
    return {
      hospitalId,
      ...(q.from || q.to ? { startedAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lt: new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000) } : {}) } } : {}),
    };
  }

  async calls(hospitalId: string, q: { from?: string; to?: string; outcome?: VoiceCallOutcome; limit: number }) {
    const rows = await this.prisma.voiceCall.findMany({
      where: { ...this.range(hospitalId, q), ...(q.outcome ? { outcome: q.outcome } : {}) },
      orderBy: { startedAt: 'desc' },
      take: q.limit,
      include: { patient: { select: { globalPatientId: true } }, _count: { select: { tools: true, transfers: true } } },
    });
    return rows.map((c) => ({ id: c.id, callNumber: c.callNumber, direction: c.direction, caller: c.callerMasked, language: c.language, status: c.status, outcome: c.outcome, patient: c.patient?.globalPatientId ?? null, startedAt: c.startedAt.toISOString(), durationSeconds: c.durationSeconds, costPaise: c.costPaise, toolCalls: c._count.tools, transferred: c._count.transfers > 0 }));
  }

  async call(hospitalId: string, id: string) {
    const c = await this.prisma.voiceCall.findFirst({
      where: { id, hospitalId },
      include: { patient: { select: { globalPatientId: true } }, events: { orderBy: { at: 'asc' } }, tools: { orderBy: { at: 'asc' } }, transfers: true, consents: true, transcripts: { orderBy: { seq: 'asc' } }, recordings: { select: { id: true, durationSeconds: true, deleteAfter: true } } },
    });
    if (!c) throw Errors.notFound('Call');
    return {
      id: c.id, callNumber: c.callNumber, direction: c.direction, caller: c.callerMasked, language: c.language, status: c.status, outcome: c.outcome, patient: c.patient?.globalPatientId ?? null,
      startedAt: c.startedAt.toISOString(), endedAt: c.endedAt?.toISOString() ?? null, durationSeconds: c.durationSeconds, costPaise: c.costPaise, errorCode: c.errorCode,
      events: c.events.map((e) => ({ type: e.type, at: e.at.toISOString(), data: e.data })),
      tools: c.tools.map((t) => ({ tool: t.tool, status: t.status, errorCode: t.errorCode, input: t.input, durationMs: t.durationMs, at: t.at.toISOString() })),
      transfers: c.transfers.map((t) => ({ reason: t.reason, at: t.at.toISOString(), note: t.note })),
      consents: c.consents.map((x) => ({ type: x.type, granted: x.granted })),
      transcript: c.transcripts.map((t) => ({ seq: t.seq, speaker: t.speaker, text: t.text, at: t.at.toISOString() })),
      recordings: c.recordings.map((r) => ({ id: r.id, durationSeconds: r.durationSeconds, deleteAfter: r.deleteAfter.toISOString() })),
    };
  }

  async analytics(hospitalId: string, q: { from?: string; to?: string }) {
    const where = this.range(hospitalId, q);
    const [byOutcome, byStatus, agg, inbound, toolFails, toolTotal] = await Promise.all([
      this.prisma.voiceCall.groupBy({ by: ['outcome'], where, _count: { _all: true } }),
      this.prisma.voiceCall.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.voiceCall.aggregate({ where, _count: { _all: true }, _avg: { durationSeconds: true }, _sum: { costPaise: true, durationSeconds: true } }),
      this.prisma.voiceCall.count({ where: { ...where, direction: 'INBOUND' } }),
      this.prisma.voiceAgentToolExecution.count({ where: { call: where, status: 'FAILED' } }),
      this.prisma.voiceAgentToolExecution.count({ where: { call: where } }),
    ]);
    const total = agg._count._all;
    const n = (o: string) => byOutcome.find((x) => x.outcome === o)?._count._all ?? 0;
    const pct = (x: number, d: number) => (d ? Math.round((x / d) * 1000) / 10 : 0);
    return {
      totalCalls: total,
      inbound,
      outbound: total - inbound,
      outcomes: Object.fromEntries(byOutcome.map((o) => [o.outcome ?? 'IN_PROGRESS', o._count._all])),
      statuses: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      bookingConversionPct: pct(n('BOOKED'), inbound),
      transferRatePct: pct(n('TRANSFERRED') + n('EMERGENCY_ESCALATED'), total),
      failedRatePct: pct(n('FAILED'), total),
      emergencies: n('EMERGENCY_ESCALATED'),
      averageDurationSeconds: Math.round(agg._avg.durationSeconds ?? 0),
      totalMinutes: Math.round((agg._sum.durationSeconds ?? 0) / 60),
      totalCostRupees: Math.round(agg._sum.costPaise ?? 0) / 100,
      toolCalls: toolTotal,
      toolFailures: toolFails,
    };
  }

  /** Deletes transcripts and recordings past each hospital's retention period. */
  async retention(now = new Date()) {
    const cfgs = await this.prisma.voiceAgentConfiguration.findMany({ select: { hospitalId: true, transcriptRetentionDays: true } });
    let transcripts = 0;
    for (const c of cfgs) {
      transcripts += (await this.prisma.voiceCallTranscript.deleteMany({ where: { call: { hospitalId: c.hospitalId, startedAt: { lt: new Date(now.getTime() - c.transcriptRetentionDays * 86_400_000) } } } })).count;
    }
    const due = await this.prisma.voiceCallRecording.findMany({ where: { deleteAfter: { lt: now } }, select: { id: true, storageKey: true }, take: 500 });
    let recordings = 0;
    for (const r of due) {
      try {
        await this.storage.remove(r.storageKey);
      } catch (e) {
        this.logger.warn({ msg: 'recording file not removed', id: r.id, error: (e as Error).message });
      }
      await this.prisma.voiceCallRecording.delete({ where: { id: r.id } });
      recordings++;
    }
    return { transcripts, recordings };
  }
}

function configView(c: { enabled: boolean; phoneNumber: string | null; languages: string[]; workingHours: Prisma.JsonValue; transferNumber: string | null; emergencyNumber: string; greeting: string | null; recordCalls: boolean; keepTranscripts: boolean; transcriptRetentionDays: number; recordingRetentionDays: number; outboundRemindersEnabled: boolean; updatedAt: Date }) {
  return { enabled: c.enabled, phoneNumber: c.phoneNumber, languages: c.languages, workingHours: c.workingHours, transferNumber: c.transferNumber, emergencyNumber: c.emergencyNumber, greeting: c.greeting, recordCalls: c.recordCalls, keepTranscripts: c.keepTranscripts, transcriptRetentionDays: c.transcriptRetentionDays, recordingRetentionDays: c.recordingRetentionDays, outboundRemindersEnabled: c.outboundRemindersEnabled, updatedAt: c.updatedAt.toISOString() as string | null };
}

function faqView(f: { id: string; language: string; question: string; answer: string; isActive: boolean; updatedAt: Date }) {
  return { id: f.id, language: f.language, question: f.question, answer: f.answer, isActive: f.isActive, updatedAt: f.updatedAt.toISOString() };
}
