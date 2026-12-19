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
export default function BillsPage() {
  const { profile } = usePatient();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  const [open, setOpen] = useState<Invoice | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { if (profile) api<Invoice[]>('/patients/me/invoices').then(setRows).catch(setError); }, [profile]);
  const due = (rows ?? []).filter((i) => i.status === 'FINALIZED').reduce((s, i) => s + i.balance, 0);
  if (open) return <InvoiceView inv={open} onBack={() => setOpen(null)} />;
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Bills & payments</h1>
        <p className="text-sm text-muted">Pay at the hospital billing counter. Online payment is not available yet.</p>
        <div className="mt-4"><FormError error={error} /></div>
        {rows && rows.length ? <p className="mt-4 text-sm">Balance due across all bills: <b className={due > 0 ? 'text-critical' : 'text-success'}>{rs(due)}</b></p> : null}
        {rows === null ? <div className="card mt-4 h-24 animate-pulse" /> : rows.length === 0 ? <p className="mt-6 text-sm text-muted">No bills yet.</p> : (
          <ul className="mt-4 space-y-2">{rows.map((i) => (
            <li key={i.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-navy">{rs(i.total)} {i.status === 'CANCELLED' ? <span className="badge bg-canvas text-muted">Cancelled</span> : i.balance > 0 ? <span className="badge bg-warning/15 text-ink">{rs(i.balance)} due</span> : <span className="badge bg-success/10 text-success">Paid</span>}</p>
                <p className="text-xs text-muted">{when(i.finalizedAt)} · {i.hospital.name} · <span className="font-mono">{i.invoiceNumber}</span></p>
              </div>
              <button className="btn-secondary h-9 px-3 text-sm" onClick={() => setOpen(i)}>View / print</button>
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
