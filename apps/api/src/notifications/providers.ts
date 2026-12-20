import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { SmsProvider, WhatsAppProvider, type ChannelSendResult, type TextMessage } from './channels';

/** E.164 (+919876543210) to the digits-only form both providers expect (919876543210). */
const digits = (e164: string) => e164.replace(/\D/g, '');
const NO_TEMPLATE: ChannelSendResult = { status: 'NOT_CONFIGURED', reason: 'No approved provider template is set for this message (Notification templates → provider template id)' };

/** 4xx other than 408/429 will fail the same way again; everything else is worth retrying. */
const retryable = (status: number) => status >= 500 || status === 408 || status === 429 || status === 0;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; json: unknown }> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    return { status: res.status, json: await res.json().catch(() => null) };
  } catch {
    return { status: 0, json: null };
  }
}

/**
 * MSG91 SMS through its Flow API. India's DLT rules allow only registered templates, so each message
 * type needs its MSG91 template id (with the DLT template behind it) and the values for ##var1##…
 */
@Injectable()
export class Msg91SmsProvider extends SmsProvider {
  readonly name = 'msg91';
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    super();
  }
  get configured() {
    return Boolean(this.config.MSG91_AUTH_KEY);
  }

  async send(m: TextMessage): Promise<ChannelSendResult> {
    if (!this.configured) return { status: 'NOT_CONFIGURED', reason: 'MSG91 is not configured (MSG91_AUTH_KEY)' };
    if (!m.template) return NO_TEMPLATE;
    const vars = Object.fromEntries(m.template.params.map((v, i) => [`var${i + 1}`, v]));
    const { status, json } = await post(`${this.config.MSG91_API_URL.replace(/\/$/, '')}/api/v5/flow`, { authkey: this.config.MSG91_AUTH_KEY! }, {
      template_id: m.template.id,
      short_url: '0',
      recipients: [{ mobiles: digits(m.to), ...vars }],
    });
    const r = json as { type?: string; message?: string } | null;
    if (status >= 200 && status < 300 && r?.type === 'success') return { status: 'SENT', providerMessageId: String(r.message ?? '') };
    return { status: 'FAILED', error: `MSG91 ${status || 'unreachable'}: ${r?.message ?? 'no answer'}`.slice(0, 300), retryable: retryable(status) };
  }
}

/**
 * WhatsApp through Meta's Cloud API. Messages the hospital starts must be approved templates; the
 * template name, language and body values come from the notification template.
 */
@Injectable()
export class MetaWhatsAppProvider extends WhatsAppProvider {
  readonly name = 'meta';
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    super();
  }
  get configured() {
    return Boolean(this.config.WHATSAPP_ACCESS_TOKEN && this.config.WHATSAPP_PHONE_NUMBER_ID);
  }

  async send(m: TextMessage): Promise<ChannelSendResult> {
    if (!this.configured) return { status: 'NOT_CONFIGURED', reason: 'WhatsApp is not configured (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID)' };
    if (!m.template) return NO_TEMPLATE;
    const { status, json } = await post(
      `${this.config.WHATSAPP_API_URL.replace(/\/$/, '')}/${this.config.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      { Authorization: `Bearer ${this.config.WHATSAPP_ACCESS_TOKEN}` },
      {
        messaging_product: 'whatsapp',
        to: digits(m.to),
        type: 'template',
        template: {
          name: m.template.id,
          language: { code: m.template.language ?? 'en' },
          ...(m.template.params.length ? { components: [{ type: 'body', parameters: m.template.params.map((text) => ({ type: 'text', text: text || '-' })) }] } : {}),
        },
      },
    );
    const r = json as { messages?: Array<{ id: string }>; error?: { message?: string; code?: number } } | null;
    if (status >= 200 && status < 300 && r?.messages?.[0]?.id) return { status: 'SENT', providerMessageId: r.messages[0].id };
    return { status: 'FAILED', error: `WhatsApp ${status || 'unreachable'}: ${r?.error?.message ?? 'no answer'}`.slice(0, 300), retryable: retryable(status) };
  }
}
