import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { PrismaService } from '../common/prisma/prisma.service';
import { OutboundVoiceProvider, type ChannelSendResult, type VoiceCallRequest } from './channels';

/** TRAI: no service calls outside 09:00–21:00 local time. */
export const CALL_WINDOW = { from: 9, to: 21 };

/**
 * Reminder calls through Exotel's Connect API: Exotel rings the patient and plays the hospital's
 * outbound flow, whose Voicebot applet streams to the voice bridge (which says the reminder and
 * can then reschedule or cancel). Written to Exotel's published API; verify with a real account.
 */
@Injectable()
export class ExotelVoiceProvider extends OutboundVoiceProvider {
  readonly name = 'exotel';
  /** Replaceable in tests. */
  now = () => new Date();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, private readonly prisma: PrismaService) {
    super();
  }

  get configured() {
    return Boolean(this.config.EXOTEL_ACCOUNT_SID && this.config.EXOTEL_API_KEY && this.config.EXOTEL_API_TOKEN && this.config.VOICE_BRIDGE_TOKEN);
  }

  async call(r: VoiceCallRequest): Promise<ChannelSendResult> {
    if (!this.configured) return { status: 'NOT_CONFIGURED', reason: 'Exotel is not configured (EXOTEL_ACCOUNT_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, VOICE_BRIDGE_TOKEN)' };
    const flowId = this.config.EXOTEL_OUTBOUND_FLOWS[r.hospitalId.toLowerCase()];
    if (!flowId) return { status: 'NOT_CONFIGURED', reason: 'No Exotel outbound flow is set for this hospital (EXOTEL_OUTBOUND_FLOWS)' };
    const cfg = await this.prisma.voiceAgentConfiguration.findUnique({ where: { hospitalId: r.hospitalId }, select: { enabled: true, phoneNumber: true, languages: true, hospital: { select: { timezone: true } } } });
    if (!cfg?.enabled || !cfg.phoneNumber) return { status: 'NOT_CONFIGURED', reason: 'The hospital has no AI receptionist number (Voice settings → phone number)' };
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: cfg.hospital.timezone }).format(this.now()));
    if (hour < CALL_WINDOW.from || hour >= CALL_WINDOW.to) return { status: 'FAILED', error: 'Outside calling hours (09:00–21:00); will try again later', retryable: true };

    const sid = this.config.EXOTEL_ACCOUNT_SID!;
    const form = new URLSearchParams({
      From: r.to,
      CallerId: cfg.phoneNumber,
      Url: `http://my.exotel.com/${sid}/exoml/start_voice/${flowId}`,
      CallType: 'trans',
      TimeLimit: '600',
      // Read by the voice bridge; the script is the plain reminder text, never clinical details.
      CustomField: JSON.stringify({ direction: 'OUTBOUND', purpose: r.purpose, lang: cfg.languages[0] ?? 'en', script: r.script.slice(0, 500), ref: r.idempotencyKey }),
    });
    let res: Response;
    try {
      res = await fetch(`${this.config.EXOTEL_API_URL.replace(/\/$/, '')}/v1/Accounts/${encodeURIComponent(sid)}/Calls/connect.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${this.config.EXOTEL_API_KEY}:${this.config.EXOTEL_API_TOKEN}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { status: 'FAILED', error: 'Exotel unreachable', retryable: true };
    }
    const json = (await res.json().catch(() => null)) as { Call?: { Sid?: string }; RestException?: { Message?: string } } | null;
    if (res.ok && json?.Call?.Sid) return { status: 'SENT', providerMessageId: json.Call.Sid };
    const retryable = res.status >= 500 || res.status === 429;
    return { status: 'FAILED', error: `Exotel ${res.status}: ${json?.RestException?.Message ?? 'no answer'}`.slice(0, 300), retryable };
  }
}
