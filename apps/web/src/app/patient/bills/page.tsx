'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { usePatient } from '@/lib/patient';

interface Invoice {
  id: string; invoiceNumber: string; status: 'FINALIZED' | 'CANCELLED'; hospital: { name: string; addressLine1: string | null; city: string | null; phone: string | null };
  visit: { visitNumber: string } | null; subtotal: number; discountTotal: number; taxTotal: number; total: number; amountPaid: number; amountRefunded: number; balance: number; finalizedAt: string | null; cancelReason: string | null;
  items: Array<{ id: string; description: string; quantity: number; unitPrice: number; discount: number; taxAmount: number; lineTotal: number }>;
  payments: Array<{ id: string; receiptNumber: string; amount: number; method: string; receivedAt: string }>;
  refunds: Array<{ id: string; refundNumber: string; amount: number; reason: string; at: string }>;
}
const rs = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : '');
const METHOD: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' };

/** The patient's finalized bills with payments and refunds. Paying online is not available yet. */
interface Checkout { keyId: string; orderId: string; amountPaise: number; currency: string; invoiceNumber: string; hospitalName: string; prefill: { name: string; email: string | null; contact: string | null } }
type CheckoutResult = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
declare global {
  interface Window { Razorpay?: new (o: Record<string, unknown>) => { open: () => void; on: (e: string, f: (r: { error?: { description?: string } }) => void) => void } }
}

/** Razorpay's own checkout script; card and UPI details are entered there, never on this site. */
function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => ok();
    s.onerror = () => fail(new Error('Could not load the payment window. Check your connection and try again.'));
    document.head.appendChild(s);
  });
}

export default function BillsPage() {
  const { profile } = usePatient();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  const [open, setOpen] = useState<Invoice | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [online, setOnline] = useState(false);
  const [paying, setPaying] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = () => api<Invoice[]>('/patients/me/invoices').then(setRows).catch(setError);
  useEffect(() => {
    if (!profile) return;
    void load();
    api<{ available: boolean }>('/patients/me/online-payment').then((r) => setOnline(r.available)).catch(() => setOnline(false));
  }, [profile]);

  async function pay(i: Invoice) {
    setPaying(i.id);
    setError(null);
    setNotice(null);
    try {
      const co = await api<Checkout>(`/patients/me/invoices/${i.id}/online-payment`, { method: 'POST' });
      await loadCheckout();
      const result = await new Promise<CheckoutResult | null>((resolve, reject) => {
        const rz = new window.Razorpay!({
          key: co.keyId, order_id: co.orderId, amount: co.amountPaise, currency: co.currency,
          name: co.hospitalName, description: `Bill ${co.invoiceNumber}`,
          prefill: { name: co.prefill.name, email: co.prefill.email ?? undefined, contact: co.prefill.contact ?? undefined },
          handler: (r: CheckoutResult) => resolve(r),
          modal: { ondismiss: () => resolve(null) },
          theme: { color: '#087F68' },
        });
        rz.on('payment.failed', (r) => reject(new Error(r.error?.description ?? 'The payment failed. No money was taken, or it will be returned by your bank.')));
        rz.open();
      });
      if (!result) return;
      // The hospital's server checks the payment with Razorpay before marking the bill paid.
      const done = await api<{ status: string; receiptNumber?: string; reason?: string }>('/patients/me/online-payments/confirm', { body: { orderId: result.razorpay_order_id, paymentId: result.razorpay_payment_id, signature: result.razorpay_signature } });
      setNotice(
        done.status === 'PAID' ? `Payment received. Receipt ${done.receiptNumber}.`
        : done.status === 'NEEDS_REVIEW' ? 'Your payment was received, but the hospital needs to check it before it shows on this bill. They will contact you if anything is needed.'
        : 'Your payment is being confirmed by the bank. This page will show it once it is confirmed.',
      );
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setPaying(null);
    }
  }
  const due = (rows ?? []).filter((i) => i.status === 'FINALIZED').reduce((s, i) => s + i.balance, 0);
  if (open) return <InvoiceView inv={open} onBack={() => setOpen(null)} />;
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Bills & payments</h1>
        <p className="text-sm text-muted">{online ? 'Pay online with UPI, card or netbanking, or at the hospital billing counter.' : 'Pay at the hospital billing counter. Online payment is not available yet.'}</p>
        <div className="mt-4"><FormError error={error} /></div>
        {notice ? <p className="mt-4 rounded-md border border-success/30 bg-success/10 p-3 text-sm text-ink" role="status">{notice}</p> : null}
        {rows && rows.length ? <p className="mt-4 text-sm">Balance due across all bills: <b className={due > 0 ? 'text-critical' : 'text-success'}>{rs(due)}</b></p> : null}
        {rows === null ? <div className="card mt-4 h-24 animate-pulse" /> : rows.length === 0 ? <p className="mt-6 text-sm text-muted">No bills yet.</p> : (
          <ul className="mt-4 space-y-2">{rows.map((i) => (
            <li key={i.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-navy">{rs(i.total)} {i.status === 'CANCELLED' ? <span className="badge bg-canvas text-muted">Cancelled</span> : i.balance > 0 ? <span className="badge bg-warning/15 text-ink">{rs(i.balance)} due</span> : <span className="badge bg-success/10 text-success">Paid</span>}</p>
                <p className="text-xs text-muted">{when(i.finalizedAt)} · {i.hospital.name} · <span className="font-mono">{i.invoiceNumber}</span></p>
              </div>
              <div className="flex gap-2">
                {online && i.status === 'FINALIZED' && i.balance > 0 ? <button className="btn-primary h-9 px-3 text-sm" disabled={paying !== null} onClick={() => void pay(i)}>{paying === i.id ? 'Opening…' : `Pay ${rs(i.balance)}`}</button> : null}
                <button className="btn-secondary h-9 px-3 text-sm" onClick={() => setOpen(i)}>View / print</button>
              </div>
            </li>
          ))}</ul>
        )}
      </main>
    </>
  );
}

function InvoiceView({ inv, onBack }: { inv: Invoice; onBack: () => void }) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8 text-sm">
      <div className="mb-4 flex gap-2 print:hidden"><button className="btn-secondary" onClick={onBack}>Back</button><button className="btn-primary" onClick={() => window.print()}>Print</button></div>
      <div className="card p-6">
        <div className="mb-4 flex justify-between border-b border-line pb-3">
          <div><p className="text-lg font-semibold text-navy">{inv.hospital.name}</p><p className="text-muted">{[inv.hospital.addressLine1, inv.hospital.city].filter(Boolean).join(', ')}{inv.hospital.phone ? ` · ${inv.hospital.phone}` : ''}</p></div>
          <div className="text-right"><p className="font-semibold">{inv.status === 'CANCELLED' ? 'Cancelled invoice' : 'Invoice'}</p><p className="font-mono">{inv.invoiceNumber}</p><p className="text-muted">{when(inv.finalizedAt)}</p></div>
        </div>
        <table className="w-full"><thead><tr className="border-b border-line text-left text-xs text-muted"><th className="py-1">Item</th><th className="text-right">Qty</th><th className="text-right">Rate</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{inv.items.map((l) => <tr key={l.id} className="border-b border-line"><td className="py-1.5">{l.description}{l.discount ? <span className="block text-xs text-muted">Discount {rs(l.discount)}</span> : null}</td><td className="text-right">{l.quantity}</td><td className="text-right">{rs(l.unitPrice)}</td><td className="text-right">{rs(l.lineTotal)}</td></tr>)}</tbody></table>
        <div className="ml-auto mt-3 w-64 space-y-1">
          <p className="flex justify-between"><span>Subtotal</span><span>{rs(inv.subtotal)}</span></p>
          {inv.discountTotal ? <p className="flex justify-between"><span>Discount</span><span>−{rs(inv.discountTotal)}</span></p> : null}
          <p className="flex justify-between"><span>GST</span><span>{rs(inv.taxTotal)}</span></p>
          <p className="flex justify-between border-t border-line pt-1 font-semibold"><span>Total</span><span>{rs(inv.total)}</span></p>
          <p className="flex justify-between"><span>Paid</span><span>{rs(inv.amountPaid)}</span></p>
          {inv.amountRefunded ? <p className="flex justify-between"><span>Refunded</span><span>{rs(inv.amountRefunded)}</span></p> : null}
          <p className="flex justify-between font-semibold"><span>Balance</span><span>{rs(inv.balance)}</span></p>
        </div>
        {inv.payments.length ? <div className="mt-4"><p className="font-medium">Payments</p>{inv.payments.map((p) => <p key={p.id} className="text-muted"><span className="font-mono">{p.receiptNumber}</span> · {METHOD[p.method] ?? p.method} · {rs(p.amount)} · {when(p.receivedAt)}</p>)}</div> : null}
        {inv.refunds.length ? <div className="mt-2"><p className="font-medium">Refunds</p>{inv.refunds.map((r) => <p key={r.id} className="text-muted"><span className="font-mono">{r.refundNumber}</span> · {rs(r.amount)} · {r.reason}</p>)}</div> : null}
        {inv.cancelReason ? <p className="mt-2 text-muted">Cancelled: {inv.cancelReason}</p> : null}
      </div>
    </main>
  );
}
