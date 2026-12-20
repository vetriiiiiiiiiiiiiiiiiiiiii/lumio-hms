import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';

export interface RazorpayOrder { id: string; amount: number; currency: string; status: string; receipt?: string }
export interface RazorpayPayment { id: string; order_id: string | null; amount: number; currency: string; status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed'; method?: string; error_description?: string | null; captured?: boolean }
export interface RazorpayRefund { id: string; payment_id: string; amount: number; status: string }

export class RazorpayError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Razorpay over its REST API (no SDK). Keys come from the environment; nothing works, and nothing is
 * offered to patients, until RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are set.
 */
@Injectable()
export class RazorpayClient {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get configured(): boolean {
    return Boolean(this.config.RAZORPAY_KEY_ID && this.config.RAZORPAY_KEY_SECRET);
  }
  get webhookConfigured(): boolean {
    return Boolean(this.config.RAZORPAY_WEBHOOK_SECRET);
  }
  /** The public key the browser checkout needs (never the secret). */
  get keyId(): string {
    return this.config.RAZORPAY_KEY_ID!;
  }

  createOrder(amountPaise: number, receipt: string, notes: Record<string, string>) {
    return this.call<RazorpayOrder>('POST', '/v1/orders', { amount: amountPaise, currency: 'INR', receipt: receipt.slice(0, 40), notes });
  }
  fetchPayment(paymentId: string) {
    return this.call<RazorpayPayment>('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
  }
  capture(paymentId: string, amountPaise: number) {
    return this.call<RazorpayPayment>('POST', `/v1/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' });
  }
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>) {
    return this.call<RazorpayRefund>('POST', `/v1/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, notes });
  }

  /** Checkout's success callback signature: HMAC-SHA256(order_id|payment_id) with the key secret. */
  checkoutSignatureValid(orderId: string, paymentId: string, signature: string): boolean {
    if (!this.configured) return false;
    const want = createHmac('sha256', this.config.RAZORPAY_KEY_SECRET!).update(`${orderId}|${paymentId}`).digest('hex');
    return safeEqualHex(want, signature);
  }

  /** Webhook signature: HMAC-SHA256 of the exact request body with the webhook secret. */
  webhookSignatureValid(rawBody: Buffer, signature: string | undefined): boolean {
    if (!this.webhookConfigured || !signature) return false;
    const want = createHmac('sha256', this.config.RAZORPAY_WEBHOOK_SECRET!).update(rawBody).digest('hex');
    return safeEqualHex(want, signature);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.configured) throw new RazorpayError('Online payment is not set up', 503);
    const auth = Buffer.from(`${this.config.RAZORPAY_KEY_ID}:${this.config.RAZORPAY_KEY_SECRET}`).toString('base64');
    let res: Response;
    try {
      res = await fetch(`${this.config.RAZORPAY_API_URL.replace(/\/$/, '')}${path}`, {
        method,
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new RazorpayError('Razorpay could not be reached', 502);
    }
    const json = (await res.json().catch(() => null)) as (T & { error?: { description?: string } }) | null;
    if (!res.ok || !json) throw new RazorpayError(json?.error?.description ?? `Razorpay answered ${res.status}`, res.status);
    return json;
  }
}
