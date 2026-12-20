import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Payment = { id: string; order_id: string; amount: number; currency: string; status: string; method: string; error_description?: string | null };

/** A stand-in for Razorpay's REST API: orders, payment lookup, capture and refunds (basic auth checked). */
export class FakeRazorpay {
  readonly orders = new Map<string, { id: string; amount: number; receipt: string; notes: Record<string, string> }>();
  readonly payments = new Map<string, Payment>();
  readonly refunds: Array<{ id: string; paymentId: string; amount: number }> = [];
  readonly calls: string[] = [];
  down = false;
  private n = 0;
  private server!: Server;

  constructor(readonly keyId: string, readonly keySecret: string, readonly webhookSecret: string) {}

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        this.calls.push(`${req.method} ${req.url}`);
        if (this.down) return send(500, { error: { description: 'Server error' } });
        if (req.headers.authorization !== `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`) return send(401, { error: { description: 'Authentication failed' } });
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        const path = req.url!;
        let m: RegExpMatchArray | null;
        if (req.method === 'POST' && path === '/v1/orders') {
          const id = `order_T${String(++this.n).padStart(8, '0')}`;
          this.orders.set(id, { id, amount: body.amount, receipt: body.receipt, notes: body.notes });
          return send(200, { id, amount: body.amount, currency: body.currency, status: 'created', receipt: body.receipt });
        }
        if (req.method === 'GET' && (m = path.match(/^\/v1\/payments\/([^/]+)$/))) {
          const p = this.payments.get(decodeURIComponent(m[1]!));
          return p ? send(200, p) : send(400, { error: { description: 'The id provided does not exist' } });
        }
        if (req.method === 'POST' && (m = path.match(/^\/v1\/payments\/([^/]+)\/capture$/))) {
          const p = this.payments.get(m[1]!)!;
          p.status = 'captured';
          return send(200, p);
        }
        if (req.method === 'POST' && (m = path.match(/^\/v1\/payments\/([^/]+)\/refund$/))) {
          const r = { id: `rfnd_T${String(++this.n).padStart(8, '0')}`, paymentId: m[1]!, amount: body.amount };
          this.refunds.push(r);
          return send(200, { id: r.id, payment_id: r.paymentId, amount: r.amount, status: 'processed' });
        }
        send(404, { error: { description: 'Not found' } });
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise((r) => this.server.close(r));
  }

  /** What Razorpay's checkout does when the patient pays: a payment against the order. */
  pay(orderId: string, opts: { status?: string; method?: string; amount?: number } = {}) {
    const o = this.orders.get(orderId)!;
    const id = `pay_T${String(++this.n).padStart(8, '0')}`;
    this.payments.set(id, { id, order_id: orderId, amount: opts.amount ?? o.amount, currency: 'INR', status: opts.status ?? 'captured', method: opts.method ?? 'upi' });
    return { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: createHmac('sha256', this.keySecret).update(`${orderId}|${id}`).digest('hex') };
  }

  webhookBody(event: string, paymentId: string) {
    const body = JSON.stringify({ event, payload: { payment: { entity: this.payments.get(paymentId) } } });
    return { body, signature: createHmac('sha256', this.webhookSecret).update(body).digest('hex') };
  }

}
