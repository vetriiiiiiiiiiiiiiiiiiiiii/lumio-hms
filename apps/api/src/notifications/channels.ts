import { Injectable } from '@nestjs/common';

export type ChannelSendResult =
  | { status: 'SENT'; providerMessageId: string }
  | { status: 'NOT_CONFIGURED'; reason: string }
  | { status: 'FAILED'; error: string; retryable: boolean };

export interface TextMessage {
  /** E.164 number. */
  to: string;
  text: string;
  /** The approved provider template and its filled values (India sends only approved templates). */
  template?: { id: string; language?: string; params: string[] };
  /** Sent to the provider so a retry is not delivered twice. */
  idempotencyKey: string;
}

export interface VoiceCallRequest {
  to: string;
  hospitalId: string;
  purpose: 'appointment.reminder' | 'followup.reminder' | 'appointment.schedule_affected';
  /** What the AI should say; it never contains clinical details. */
  script: string;
  idempotencyKey: string;
}

/**
 * SMS adapter. India needs DLT entity and template registration before any provider will deliver,
 * so no provider is wired in yet. A concrete adapter (e.g. MSG91, Gupshup, Exotel SMS) implements this
 * interface and is selected by SMS_PROVIDER once credentials exist. See docs/INTEGRATION_GUIDE.md.
 */
export abstract class SmsProvider {
  abstract readonly name: string;
  abstract readonly configured: boolean;
  abstract send(message: TextMessage): Promise<ChannelSendResult>;
}

/** WhatsApp Business adapter (Meta Cloud API or a BSP). Needs an approved business number and templates. */
export abstract class WhatsAppProvider {
  abstract readonly name: string;
  abstract readonly configured: boolean;
  abstract send(message: TextMessage): Promise<ChannelSendResult>;
}

/** Outbound AI call adapter (cloud telephony + the voice media bridge). */
export abstract class OutboundVoiceProvider {
  abstract readonly name: string;
  abstract readonly configured: boolean;
  abstract call(request: VoiceCallRequest): Promise<ChannelSendResult>;
}

@Injectable()
export class NotConnectedSmsProvider extends SmsProvider {
  readonly name = 'none';
  readonly configured = false;
  async send(): Promise<ChannelSendResult> {
    return { status: 'NOT_CONFIGURED', reason: 'No SMS provider is connected (needs provider account and DLT templates)' };
  }
}

@Injectable()
export class NotConnectedWhatsAppProvider extends WhatsAppProvider {
  readonly name = 'none';
  readonly configured = false;
  async send(): Promise<ChannelSendResult> {
    return { status: 'NOT_CONFIGURED', reason: 'No WhatsApp provider is connected (needs a business number and approved templates)' };
  }
}

@Injectable()
export class NotConnectedVoiceProvider extends OutboundVoiceProvider {
  readonly name = 'none';
  readonly configured = false;
  async call(): Promise<ChannelSendResult> {
    return { status: 'NOT_CONFIGURED', reason: 'No telephony provider is connected (needs Exotel/Knowlarity account and the voice bridge)' };
  }
}
