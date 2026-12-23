import { Inject, Injectable, Logger } from '@nestjs/common';
import { maskEmail } from '@lumio/shared-utils';
import { APP_CONFIG, type AppConfig } from '../common/config/env';

export interface EmailAttachment {
  fileName: string;
  contentType: string;
  content: Buffer;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Template name for logs (never log content). */
  template: string;
  /** Passed to the provider so a retried send is delivered once. */
  idempotencyKey?: string;
  attachments?: EmailAttachment[];
}

export type EmailSendResult =
  | { status: 'SENT'; providerMessageId: string }
  | { status: 'NOT_CONFIGURED' }
  /** `detail` is the provider's own explanation. It can name addresses: show it, never log or store it. */
  | { status: 'FAILED'; error: string; detail?: string };

export abstract class EmailProvider {
  abstract readonly configured: boolean;
  abstract send(message: EmailMessage): Promise<EmailSendResult>;
}

/** Resend transactional email (https://resend.com/docs/api-reference/emails/send-email). */
@Injectable()
export class ResendEmailProvider extends EmailProvider {
  private readonly logger = new Logger('Email');
  readonly configured: boolean;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    super();
    this.configured = Boolean(config.RESEND_API_KEY);
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (!this.config.RESEND_API_KEY) {
      this.logger.warn({ msg: 'email not sent: provider not configured', template: message.template, to: maskEmail(message.to) });
      return { status: 'NOT_CONFIGURED' };
    }
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey } : {}),
        },
        body: JSON.stringify({ from: this.config.EMAIL_FROM, to: [message.to], subject: message.subject, html: message.html, text: message.text,
          ...(message.attachments?.length ? { attachments: message.attachments.map((a) => ({ filename: a.fileName, content: a.content.toString('base64'), content_type: a.contentType })) } : {}),
        }),
        // Attachments take longer to upload.
        signal: AbortSignal.timeout(message.attachments?.length ? 60_000 : 10_000),
      });
      if (!res.ok) {
        const error = `HTTP ${res.status}`;
        this.logger.error({ msg: 'email send failed', template: message.template, to: maskEmail(message.to), error });
        const reason = (await res.json().catch(() => null)) as { message?: unknown } | null;
        return { status: 'FAILED', error, ...(typeof reason?.message === 'string' ? { detail: reason.message.slice(0, 300) } : {}) };
      }
      const body = (await res.json()) as { id?: string };
      return { status: 'SENT', providerMessageId: body.id ?? '' };
    } catch (err) {
      this.logger.error({ msg: 'email send failed', template: message.template, to: maskEmail(message.to), error: (err as Error).message });
      return { status: 'FAILED', error: (err as Error).message };
    }
  }
}
