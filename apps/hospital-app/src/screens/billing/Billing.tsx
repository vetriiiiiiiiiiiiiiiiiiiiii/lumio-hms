import { useCallback, useEffect, useRef, useState } from 'react';
import { SavedCopy } from '../../components/SavedCopy';
import { DocInfoLine, loadDocInfo } from '../../components/DocInfo';
import { printPage } from '../../lib/host';
import { useLiveRefresh } from '../../lib/live';
import { api } from '../../lib/api';
import type { PatientSummary } from '../../lib/types';
import { METHOD_LABEL, newKey, PAYMENT_METHODS, rs, type CashSession, type Invoice } from '../../lib/pharmacy';
import { Empty, ErrorBox, Field, fieldErrors, fmtDateTime, localDay, Modal, PageHeader, Select, StageBadge, Tabs, titleCase, useAction, type Journey } from '../../components/ui';
import { PatientSearch } from '../reception/PatientPicker';
import type { Hospital } from '../Workspace';

type Tab = 'due' | 'invoices' | 'session' | 'report' | 'services' | 'online';
type Row = Invoice;
const STATUS: Record<string, string> = { DRAFT: 'bg-warning/10 text-warning', FINALIZED: 'bg-primary-subtle text-primary', CANCELLED: 'bg-canvas text-muted' };

/** One billing engine: invoices from visit charges or the service catalogue, payments, refunds, counters. */
export function Billing({ hospital }: { hospital: Hospital }) {
  useEffect(() => { void loadDocInfo(hospital.hospitalId); }, [hospital.hospitalId]);
  const can = (p: string) => hospital.permissions.includes(p);
  const [tab, setTab] = useState<Tab>(can('billing.invoice.read') ? 'due' : 'invoices');
  const tabs: Array<{ id: Tab; label: string }> = [{ id: 'invoices', label: 'Invoices' }];
  if (can('billing.invoice.read')) tabs.unshift({ id: 'due', label: 'To collect today' });
  if (can('billing.payment.receive')) tabs.push({ id: 'session', label: 'My cash counter' });
  if (can('billing.reconcile')) tabs.push({ id: 'report', label: 'Daily report' });
  if (can('billing.invoice.read')) tabs.push({ id: 'online', label: 'Online payments' });
  if (can('hospital.settings.manage')) tabs.push({ id: 'services', label: 'Service prices' });
  return (
    <div className="max-w-6xl">
      <PageHeader title="Billing" subtitle="Prices are copied onto the invoice; a finalized invoice never changes. Payments patients make online (Razorpay) are checked with Razorpay before they are applied." />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'due' ? <DueToday hospital={hospital} /> : tab === 'online' ? <OnlinePayments base={`/hospitals/${hospital.hospitalId}`} /> : tab === 'invoices' ? <Invoices hospital={hospital} /> : tab === 'session' ? <Session base={`/hospitals/${hospital.hospitalId}`} /> : tab === 'report' ? <Report base={`/hospitals/${hospital.hospitalId}`} /> : <Services base={`/hospitals/${hospital.hospitalId}`} />}
    </div>
  );
}

interface DueRow { visitId: string; visitNumber: string; tokenNumber: number | null; patient: { id: string; globalPatientId: string; fullName: string }; doctor: string; journey: Journey | null; unbilled: number; onInvoices: number; due: number; draftInvoiceId: string | null; openInvoiceId: string | null }

/** Today's outpatients who still owe something, so nobody has to be searched for. Finished patients come first. */
function DueToday({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<DueRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const canBill = hospital.permissions.includes('billing.invoice.create');
  const load = useCallback(() => api<{ items: DueRow[] }>(`${base}/billing/due`).then((r) => { setRows(r.items); setError(null); }).catch(setError), [base]);
  useLiveRefresh(['billing', 'clinical', 'lab', 'radiology', 'pharmacy', 'appointments'], load);
  useEffect(() => { void load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  const bill = (r: DueRow) => act.run(async () => {
    if (r.draftInvoiceId) {
      if (r.unbilled > 0) await api(`${base}/billing/invoices/${r.draftInvoiceId}/visit-charges`, { body: {} });
      setOpenId(r.draftInvoiceId);
    } else if (r.unbilled > 0) setOpenId((await api<Invoice>(`${base}/billing/invoices`, { body: { patientId: r.patient.id, visitId: r.visitId } })).id);
    else setOpenId(r.openInvoiceId);
  });
  const finished = (r: DueRow) => r.journey?.stage === 'DONE';
  const sorted = rows ? [...rows].sort((a, b) => Number(finished(b)) - Number(finished(a))) : null;
  return (
    <>
      <ErrorBox error={error ?? act.error} />
      <div className="card overflow-hidden">
        {sorted === null ? <div className="h-32 animate-pulse" /> : sorted.length === 0 ? <Empty title="Nothing to collect" body="Patients appear here as soon as they have something to pay today." /> : (
          <table className="data"><thead><tr><th>Token</th><th>Patient</th><th>Doctor</th><th>Now</th><th className="text-right">To pay</th><th /></tr></thead>
            <tbody>{sorted.map((r) => (
              <tr key={r.visitId}>
                <td className="text-xl font-bold text-primary">{r.tokenNumber}</td>
                <td><b>{r.patient.fullName}</b><span className="block text-xs text-muted">{r.patient.globalPatientId} · {r.visitNumber}</span></td>
                <td>{r.doctor}</td>
                <td>{finished(r) ? <span className="badge bg-success/10 text-success">Finished: collect now</span> : r.journey ? <StageBadge journey={r.journey} /> : null}</td>
                <td className="text-right font-semibold">{rs(r.due)}{r.unbilled > 0 && r.onInvoices > 0 ? <span className="block text-xs font-normal text-muted">{rs(r.unbilled)} not billed yet</span> : null}</td>
                <td className="text-right">{canBill || (r.unbilled === 0 && r.openInvoiceId) ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void bill(r)}>{r.draftInvoiceId ? 'Continue bill' : r.unbilled > 0 ? 'Make bill' : 'Take payment'}</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {openId ? <InvoiceModal hospital={hospital} id={openId} onClose={() => { setOpenId(null); void load(); }} /> : null}
    </>
  );
}

function Invoices({ hospital }: { hospital: Hospital }) {
  const [status, setStatus] = useState('unpaid');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Row[]>(`${base}/billing/invoices?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => { setRows(r); setError(null); }).catch(setError), [base, status, q]);
  useLiveRefresh(['billing'], load);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <div className="mb-3 flex flex-wrap justify-between gap-2">
        <div className="flex gap-2">
          <input className="field-input w-64" placeholder="Invoice no., patient name or ID" aria-label="Search invoices" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="field-input w-44" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="unpaid">Balance due</option><option value="DRAFT">Drafts</option><option value="FINALIZED">Finalized</option><option value="CANCELLED">Cancelled</option><option value="all">All</option>
          </select>
        </div>
        {hospital.permissions.includes('billing.invoice.create') ? <button className="btn-primary" onClick={() => setCreating(true)}>New invoice</button> : null}
      </div>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No invoices here" /> : (
          <table className="data"><thead><tr><th>Invoice</th><th>Patient</th><th className="text-right">Total</th><th className="text-right">Balance</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((i) => (
              <tr key={i.id}>
                <td><span className="font-mono">{i.invoiceNumber}</span><span className="block text-xs text-muted">{fmtDateTime(i.finalizedAt ?? i.createdAt)}{i.visit ? ` · ${i.visit.visitNumber}` : ''}</span></td>
                <td><b>{i.patient.fullName}</b><span className="block text-xs text-muted">{i.patient.globalPatientId}</span></td>
                <td className="text-right">{rs(i.total)}</td>
                <td className={`text-right ${i.balance > 0 && i.status === 'FINALIZED' ? 'font-semibold text-critical' : ''}`}>{rs(i.balance)}</td>
                <td><span className={`badge ${STATUS[i.status]}`}>{titleCase(i.status)}</span></td>
                <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpenId(i.id)}>Open</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {creating ? <NewInvoice hospital={hospital} onClose={(id) => { setCreating(false); if (id) setOpenId(id); void load(); }} /> : null}
      {openId ? <InvoiceModal hospital={hospital} id={openId} onClose={() => { setOpenId(null); void load(); }} /> : null}
    </>
  );
}

interface VisitRow { id: string; visitNumber: string; checkedInAt: string; doctor: string; invoices: Array<{ id: string; invoiceNumber: string; status: string }>; unbilledLines: number; unbilledAmount: number }

function NewInvoice({ hospital, onClose }: { hospital: Hospital; onClose: (id?: string) => void }) {
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [visits, setVisits] = useState<VisitRow[] | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  useEffect(() => { if (patient) api<VisitRow[]>(`${base}/billing/patients/${patient.id}/visits`).then(setVisits).catch(act.setError); }, [base, patient]);
  const create = (visitId?: string) => act.run(async () => {
    const inv = await api<Invoice>(`${base}/billing/invoices`, { body: { patientId: patient!.id, visitId } });
    onClose(inv.id);
  });
  return (
    <Modal wide title="New invoice" onClose={() => onClose()}>
      <ErrorBox error={act.error} />
      {!patient ? <PatientSearch hospital={hospital} onPick={setPatient} autoFocus placeholder="Find the patient" /> : (
        <div className="space-y-3">
          <p className="text-sm"><b>{patient.fullName}</b> · {patient.globalPatientId} <button className="ml-2 text-xs text-primary" onClick={() => { setPatient(null); setVisits(null); }}>Change</button></p>
          <p className="text-sm text-muted">Bill a visit to pull in its consultation fee, tests, scans and dispensed medicines automatically.</p>
          <div className="card overflow-hidden">
            {visits === null ? <div className="h-16 animate-pulse" /> : visits.length === 0 ? <Empty title="No visits at this hospital" /> : (
              <table className="data"><tbody>{visits.map((v) => (
                <tr key={v.id}>
                  <td><span className="font-mono">{v.visitNumber}</span><span className="block text-xs text-muted">{fmtDateTime(v.checkedInAt)} · {v.doctor}</span></td>
                  <td className="text-sm">{v.unbilledLines ? <>{v.unbilledLines} unbilled · <b>{rs(v.unbilledAmount)}</b></> : <span className="text-muted">Nothing unbilled</span>}{v.invoices.length ? <span className="block text-xs text-muted">{v.invoices.map((i) => `${i.invoiceNumber} (${titleCase(i.status)})`).join(', ')}</span> : null}</td>
                  <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" disabled={act.busy || v.invoices.some((i) => i.status === 'DRAFT')} onClick={() => void create(v.id)}>Bill this visit</button></td>
                </tr>
              ))}</tbody></table>
            )}
          </div>
          <div className="flex justify-end"><button className="btn-secondary" disabled={act.busy} onClick={() => void create()}>Invoice without a visit</button></div>
        </div>
      )}
    </Modal>
  );
}

interface Service { id: string; code: string; name: string; category: string; price: number; taxRatePercent: number; isActive: boolean }

function InvoiceModal({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [inv, setInv] = useState<Invoice | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [add, setAdd] = useState({ serviceId: '', quantity: '1' });
  const [pay, setPay] = useState({ amount: '', method: 'CASH', reference: '' });
  const payKey = useRef(newKey());
  const [printing, setPrinting] = useState<'invoice' | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const take = (i: Invoice) => { setInv(i); setPay((p) => ({ ...p, amount: i.balance > 0 ? String(i.balance) : '' })); };
  useEffect(() => {
    void act.run(async () => take(await api<Invoice>(`${base}/billing/invoices/${id}`)));
    api<Service[]>(`${base}/billing/services`).then((s) => setServices(s.filter((x) => x.isActive))).catch(() => undefined);
  }, [base, id]);
  if (!inv) return <Modal title="Invoice" onClose={onClose}><ErrorBox error={act.error} /><div className="h-24 animate-pulse" /></Modal>;
  const call = (path: string, body: unknown = {}, method?: string) => act.run(async () => take(await api<Invoice>(`${base}/billing/invoices/${id}${path}`, { body, method })));
  const draft = inv.status === 'DRAFT';
  const discount = (lineId: string, current: number) => {
    const amount = window.prompt('Discount on this line in ₹ (0 removes it)', String(current));
    if (amount === null) return;
    const reason = Number(amount) > 0 ? window.prompt('Reason for the discount (recorded and audited)') : '';
    if (Number(amount) > 0 && !reason) return;
    void call(`/items/${lineId}/discount`, { discount: Number(amount), reason: reason || undefined }, 'PUT');
  };
  const cancel = () => {
    const reason = window.prompt(inv.status === 'FINALIZED' ? 'Cancel this invoice? Every payment must be refunded first. Reason:' : 'Why is this draft being cancelled?');
    if (reason && reason.trim().length >= 5) void call('/cancel', { reason: reason.trim() });
  };
  const receive = async () => {
    const res = await act.run(() => api<{ invoice: Invoice }>(`${base}/billing/invoices/${id}/payments`, { body: { amount: Number(pay.amount), method: pay.method, reference: pay.method === 'CASH' ? undefined : pay.reference, idempotencyKey: payKey.current } }));
    if (res) { take(res.invoice); payKey.current = newKey(); setPay({ amount: res.invoice.balance > 0 ? String(res.invoice.balance) : '', method: 'CASH', reference: '' }); }
  };
  const refund = (p: Invoice['payments'][number]) => {
    const left = Math.round((p.amount - p.refunded) * 100) / 100;
    const amount = window.prompt(`Refund amount in ₹ (up to ${left})`, String(left));
    if (!amount) return;
    const reason = window.prompt('Reason for the refund (recorded and audited)');
    if (!reason || reason.trim().length < 5) return;
    void act.run(async () => take((await api<{ invoice: Invoice }>(`${base}/billing/invoices/${id}/refunds`, { body: { paymentId: p.id, amount: Number(amount), method: p.method, reference: p.method === 'CASH' ? undefined : p.reference ?? undefined, reason: reason.trim(), idempotencyKey: newKey() } })).invoice));
  };
  if (printing) return <PrintInvoice hospitalId={hospital.hospitalId} inv={inv} onDone={() => setPrinting(null)} />;
  return (
    <Modal wide title={`${inv.invoiceNumber} · ${inv.patient.fullName}`} onClose={onClose}>
      <p className="mb-3 flex flex-wrap items-center gap-x-1 text-sm text-muted">{inv.patient.globalPatientId}{inv.visit ? ` · ${inv.visit.visitNumber}` : ''} · <span className={`badge ${STATUS[inv.status]}`}>{titleCase(inv.status)}</span>{inv.cancelReason ? ` · ${inv.cancelReason}` : ''}{inv.status !== 'DRAFT' ? <SavedCopy key={`${inv.amountPaid}-${inv.amountRefunded}-${inv.status}`} hospitalId={hospital.hospitalId} sourceId={inv.id} kind="INVOICE" className="btn-ghost ml-auto text-xs" /> : null}</p>
      <ErrorBox error={act.error} />
      <table className="data mb-3"><thead><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Rate</th><th className="text-right">Discount</th><th className="text-right">GST</th><th className="text-right">Amount</th><th /></tr></thead>
        <tbody>{inv.items.length === 0 ? <tr><td colSpan={7} className="text-muted">No lines yet.</td></tr> : inv.items.map((l) => (
          <tr key={l.id}>
            <td>{l.description}<span className="block text-xs text-muted">{titleCase(l.sourceType)}{l.discountReason ? ` · discount: ${l.discountReason} (${l.discountApprovedBy})` : ''}</span></td>
            <td className="text-right">{l.quantity}</td><td className="text-right">{rs(l.unitPrice)}</td>
            <td className="text-right">{l.discount ? `−${rs(l.discount)}` : '—'}</td>
            <td className="text-right">{l.taxRatePercent ? <>{rs(l.taxAmount)}<span className="block text-xs text-muted">{l.taxRatePercent}%</span></> : '—'}</td>
            <td className="text-right font-medium">{rs(l.lineTotal)}</td>
            <td className="whitespace-nowrap text-right text-xs">{draft && can('billing.discount.approve') ? <button className="text-primary" onClick={() => discount(l.id, l.discount)}>Discount</button> : null}{draft && can('billing.invoice.create') ? <button className="ml-2 text-critical" onClick={() => void call(`/items/${l.id}`, undefined, 'DELETE')}>Remove</button> : null}</td>
          </tr>
        ))}</tbody>
        <tfoot>
          <tr><td colSpan={5} className="text-right text-sm text-muted">Subtotal</td><td className="text-right text-sm">{rs(inv.subtotal)}</td><td /></tr>
          {inv.discountTotal ? <tr><td colSpan={5} className="text-right text-sm text-muted">Discount</td><td className="text-right text-sm">−{rs(inv.discountTotal)}</td><td /></tr> : null}
          <tr><td colSpan={5} className="text-right text-sm text-muted">GST</td><td className="text-right text-sm">{rs(inv.taxTotal)}</td><td /></tr>
          <tr><td colSpan={5} className="text-right font-semibold">Total</td><td className="text-right text-lg font-semibold">{rs(inv.total)}</td><td /></tr>
          {inv.status !== 'DRAFT' ? <tr><td colSpan={5} className="text-right text-sm">Paid {rs(inv.amountPaid)}{inv.amountRefunded ? ` · refunded ${rs(inv.amountRefunded)}` : ''} · <b>balance</b></td><td className={`text-right font-semibold ${inv.balance > 0 ? 'text-critical' : 'text-success'}`}>{rs(inv.balance)}</td><td /></tr> : null}
        </tfoot>
      </table>

      {draft && can('billing.invoice.create') ? (
        <div className="mb-3 flex flex-wrap items-end gap-2 rounded-md bg-canvas p-3">
          <select className="field-input w-72" aria-label="Service" value={add.serviceId} onChange={(e) => setAdd({ ...add, serviceId: e.target.value })}><option value="">Add a service…</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name} · {rs(s.price)}</option>)}</select>
          <input className="field-input w-20" type="number" min={1} step={1} aria-label="Quantity" value={add.quantity} onChange={(e) => setAdd({ ...add, quantity: e.target.value })} />
          <button className="btn-secondary" disabled={act.busy || !add.serviceId} onClick={() => void call('/items', { serviceId: add.serviceId, quantity: Number(add.quantity) }).then(() => setAdd({ serviceId: '', quantity: '1' }))}>Add</button>
          {inv.visit ? <button className="btn-ghost" disabled={act.busy} onClick={() => void call('/visit-charges')}>Pull new visit charges</button> : null}
        </div>
      ) : null}

      {inv.status === 'FINALIZED' && inv.balance > 0 && can('billing.payment.receive') ? (
        <div className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-line p-3">
          <Field label="Amount ₹" type="number" min={0.01} step="0.01" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
          <Select label="Method" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select>
          {pay.method !== 'CASH' ? <Field label="Reference (UTR / card slip)" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /> : null}
          <button className="btn-primary" disabled={act.busy || !(Number(pay.amount) > 0) || (pay.method !== 'CASH' && pay.reference.trim().length < 3)} onClick={() => void receive()}>Record payment</button>
          {pay.method === 'CASH' ? <p className="w-full text-xs text-muted">Cash needs your counter to be open (My cash counter tab).</p> : <p className="w-full text-xs text-muted">Confirm the money has arrived before recording it; this does not contact a bank.</p>}
        </div>
      ) : null}

      {inv.payments.length ? (
        <div className="mb-3">
          <p className="mb-1 text-sm font-medium">Payments</p>
          <table className="data"><tbody>{inv.payments.map((p) => (
            <tr key={p.id}><td className="font-mono text-xs">{p.receiptNumber}</td><td className="text-sm">{METHOD_LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ''}<span className="block text-xs text-muted">{fmtDateTime(p.receivedAt)} · {p.receivedBy}</span></td>
              <td className="text-right">{rs(p.amount)}{p.refunded ? <span className="block text-xs text-muted">refunded {rs(p.refunded)}</span> : null}</td>
              <td className="text-right">{can('billing.refund.process') && p.amount - p.refunded > 0.004 ? <button className="btn-ghost h-8 px-3 text-xs" disabled={act.busy} onClick={() => refund(p)}>Refund</button> : null}</td></tr>
          ))}</tbody></table>
        </div>
      ) : null}
      {inv.refunds.length ? <p className="mb-3 text-xs text-muted">Refunds: {inv.refunds.map((r) => `${r.refundNumber} ${rs(r.amount)} (${r.reason})`).join(' · ')}</p> : null}

      <div className="flex flex-wrap justify-end gap-2">
        {inv.status !== 'CANCELLED' && can('billing.invoice.create') ? <button className="btn-ghost" disabled={act.busy} onClick={cancel}>Cancel invoice</button> : null}
        {inv.status !== 'DRAFT' ? <button className="btn-secondary" onClick={() => setPrinting('invoice')}>Print</button> : null}
        {draft && can('billing.invoice.create') ? <button className="btn-primary" disabled={act.busy || inv.items.length === 0} onClick={() => { if (window.confirm('Finalize this invoice? Lines and prices cannot be changed afterwards.')) void call('/finalize'); }}>Finalize</button> : null}
      </div>
    </Modal>
  );
}

function PrintInvoice({ hospitalId, inv, onDone }: { hospitalId: string; inv: Invoice; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(() => { void printPage().finally(onDone); }, 100);
    return () => clearTimeout(t);
  }, []);
  const h = inv.hospital;
  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-white p-10 text-sm text-black">
      <div className="mb-6 flex justify-between border-b pb-4">
        <div><p className="text-xl font-semibold">{h.name}</p><p>{[h.addressLine1, h.city, h.state].filter(Boolean).join(', ')}</p>{h.phone ? <p>{h.phone}</p> : null}</div>
        <div className="text-right"><p className="text-lg font-semibold">{inv.status === 'CANCELLED' ? 'CANCELLED INVOICE' : 'INVOICE'}</p><p className="font-mono">{inv.invoiceNumber}</p><p>{fmtDateTime(inv.finalizedAt)}</p></div>
      </div>
      <p className="mb-4">Patient: <b>{inv.patient.fullName}</b> · {inv.patient.globalPatientId}{inv.visit ? ` · Visit ${inv.visit.visitNumber}` : ''}</p>
      <table className="mb-4 w-full border-collapse"><thead><tr className="border-b text-left"><th className="py-1">Item</th><th className="text-right">Qty</th><th className="text-right">Rate</th><th className="text-right">Disc.</th><th className="text-right">GST</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{inv.items.map((l) => <tr key={l.id} className="border-b"><td className="py-1">{l.description}</td><td className="text-right">{l.quantity}</td><td className="text-right">{rs(l.unitPrice)}</td><td className="text-right">{l.discount ? rs(l.discount) : ''}</td><td className="text-right">{l.taxAmount ? `${rs(l.taxAmount)} (${l.taxRatePercent}%)` : ''}</td><td className="text-right">{rs(l.lineTotal)}</td></tr>)}</tbody></table>
      <div className="ml-auto w-72 space-y-1">
        <p className="flex justify-between"><span>Subtotal</span><span>{rs(inv.subtotal)}</span></p>
        <p className="flex justify-between"><span>Discount</span><span>−{rs(inv.discountTotal)}</span></p>
        <p className="flex justify-between"><span>GST</span><span>{rs(inv.taxTotal)}</span></p>
        <p className="flex justify-between border-t pt-1 font-semibold"><span>Total</span><span>{rs(inv.total)}</span></p>
        <p className="flex justify-between"><span>Paid</span><span>{rs(inv.amountPaid)}</span></p>
        {inv.amountRefunded ? <p className="flex justify-between"><span>Refunded</span><span>{rs(inv.amountRefunded)}</span></p> : null}
        <p className="flex justify-between font-semibold"><span>Balance</span><span>{rs(inv.balance)}</span></p>
      </div>
      {inv.payments.length ? <p className="mt-6 text-xs">Receipts: {inv.payments.map((p) => `${p.receiptNumber} ${METHOD_LABEL[p.method]} ${rs(p.amount)}`).join(' · ')}</p> : null}
      <p className="mt-10 text-xs text-gray-500">Computer-generated by Lumio HMS. The GST invoice format has not yet been reviewed by a tax professional.</p>
      <DocInfoLine hospitalId={hospitalId} />
    </div>
  );
}

function Session({ base }: { base: string }) {
  const [s, setS] = useState<CashSession | null | undefined>(undefined);
  const [float, setFloat] = useState('0');
  const [count, setCount] = useState({ countedCash: '', notes: '' });
  const act = useAction();
  const load = useCallback(() => api<{ session: CashSession | null }>(`${base}/billing/session`).then((r) => setS(r.session)).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);
  if (s === undefined) return <div className="card h-24 animate-pulse" />;
  if (!s) return (
    <div className="card max-w-md space-y-3 p-4">
      <ErrorBox error={act.error} />
      <p className="text-sm">Your cash counter is closed. Open it with the cash in your drawer to take cash payments.</p>
      <Field label="Opening float ₹" type="number" min={0} step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} />
      <button className="btn-primary" disabled={act.busy} onClick={() => void act.run(async () => { await api(`${base}/billing/session/open`, { body: { openingFloat: Number(float) } }); await load(); })}>Open counter</button>
    </div>
  );
  return (
    <div className="card max-w-xl space-y-3 p-4">
      <ErrorBox error={act.error} />
      <p className="text-sm">Open since {fmtDateTime(s.openedAt)} with a float of {rs(s.openingFloat)}.</p>
      <table className="data"><tbody>
        {s.payments.map((p) => <tr key={`p${p.method}`}><td>{METHOD_LABEL[p.method]} received</td><td className="text-right">{p.count}</td><td className="text-right">{rs(p.amount)}</td></tr>)}
        {s.refunds.map((p) => <tr key={`r${p.method}`}><td>{METHOD_LABEL[p.method]} refunded</td><td className="text-right">{p.count}</td><td className="text-right">−{rs(p.amount)}</td></tr>)}
        <tr><td className="font-semibold">Cash expected in drawer</td><td /><td className="text-right font-semibold">{rs(s.expectedCash)}</td></tr>
      </tbody></table>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Cash counted ₹" type="number" min={0} step="0.01" value={count.countedCash} onChange={(e) => setCount({ ...count, countedCash: e.target.value })} />
        <Field label="Notes" value={count.notes} onChange={(e) => setCount({ ...count, notes: e.target.value })} />
      </div>
      <button className="btn-primary" disabled={act.busy || count.countedCash === ''} onClick={() => void act.run(async () => {
        const closed = await api<CashSession>(`${base}/billing/session/close`, { body: { countedCash: Number(count.countedCash), notes: count.notes || undefined } });
        window.alert(`Counter closed. Expected ${rs(closed.expectedCash)}, counted ${rs(closed.countedCash ?? 0)}, difference ${rs(closed.variance ?? 0)}.`);
        await load();
      })}>Close counter</button>
    </div>
  );
}

interface DailyReport { date: string; payments: Array<{ method: string; count: number; amount: number }>; refunds: Array<{ method: string; count: number; amount: number }>; collected: number; refunded: number; net: number; invoicesFinalized: number; invoicedAmount: number; discountsGiven: number; invoicesCancelled: number; outstanding: { invoices: number; amount: number } }

function Report({ base }: { base: string }) {
  const [date, setDate] = useState(localDay());
  const [r, setR] = useState<DailyReport | null>(null);
  const [sessions, setSessions] = useState<CashSession[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setR(null);
    api<DailyReport>(`${base}/billing/reports/daily?date=${date}`).then(setR).catch(setError);
    api<CashSession[]>(`${base}/billing/sessions?date=${date}`).then(setSessions).catch(() => undefined);
  }, [base, date]);
  return (
    <>
      <div className="mb-3"><input type="date" className="field-input w-48" aria-label="Date" value={date} max={localDay()} onChange={(e) => setDate(e.target.value)} /></div>
      <ErrorBox error={error} />
      {!r ? <div className="card h-32 animate-pulse" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-4 gap-3">
            {[['Collected', rs(r.collected)], ['Refunded', rs(r.refunded)], ['Net', rs(r.net)], ['Outstanding (all days)', `${rs(r.outstanding.amount)} · ${r.outstanding.invoices}`]].map(([k, v]) => <div key={k} className="card p-3"><p className="text-xs text-muted">{k}</p><p className="text-lg font-semibold">{v}</p></div>)}
          </div>
          <div className="card overflow-hidden"><table className="data"><thead><tr><th>Method</th><th className="text-right">Payments</th><th className="text-right">Amount</th><th className="text-right">Refunds</th><th className="text-right">Amount</th></tr></thead>
            <tbody>{PAYMENT_METHODS.map((m) => { const p = r.payments.find((x) => x.method === m); const f = r.refunds.find((x) => x.method === m); return p || f ? <tr key={m}><td>{METHOD_LABEL[m]}</td><td className="text-right">{p?.count ?? 0}</td><td className="text-right">{rs(p?.amount ?? 0)}</td><td className="text-right">{f?.count ?? 0}</td><td className="text-right">{rs(f?.amount ?? 0)}</td></tr> : null; })}
              {r.payments.length + r.refunds.length === 0 ? <tr><td colSpan={5} className="text-muted">No money moved on this day.</td></tr> : null}</tbody></table></div>
          <p className="text-sm text-muted">{r.invoicesFinalized} invoices finalized ({rs(r.invoicedAmount)}), discounts {rs(r.discountsGiven)}, {r.invoicesCancelled} cancelled.</p>
          <div className="card overflow-hidden"><table className="data"><thead><tr><th>Cashier</th><th>Opened</th><th className="text-right">Expected</th><th className="text-right">Counted</th><th className="text-right">Difference</th></tr></thead>
            <tbody>{sessions.length === 0 ? <tr><td colSpan={5} className="text-muted">No counters opened.</td></tr> : sessions.map((s) => <tr key={s.id}><td>{s.staff}</td><td className="text-xs">{fmtDateTime(s.openedAt)}{s.closedAt ? ` – ${fmtDateTime(s.closedAt)}` : ' · open'}</td><td className="text-right">{rs(s.expectedCash)}</td><td className="text-right">{s.countedCash === null ? '—' : rs(s.countedCash)}</td><td className={`text-right ${s.variance ? 'text-critical' : ''}`}>{s.variance === null ? '—' : rs(s.variance)}</td></tr>)}</tbody></table></div>
        </div>
      )}
    </>
  );
}

const CATEGORIES = ['CONSULTATION', 'PROCEDURE', 'ROOM', 'LAB', 'RADIOLOGY', 'PHARMACY', 'OTHER'];

function Services({ base }: { base: string }) {
  const [rows, setRows] = useState<Service[] | null>(null);
  const [edit, setEdit] = useState<Service | 'new' | null>(null);
  const load = useCallback(() => api<Service[]>(`${base}/billing/services?includeInactive=true`).then(setRows).catch(() => setRows([])), [base]);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => setEdit('new')}>Add service</button></div>
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-24 animate-pulse" /> : rows.length === 0 ? <Empty title="No billable services yet" body="Consultation fees come from doctor profiles; tests, scans and medicines from their catalogues. Add other services here." /> : (
          <table className="data"><thead><tr><th>Service</th><th>Category</th><th className="text-right">Price</th><th className="text-right">GST</th><th /></tr></thead>
            <tbody>{rows.map((s) => <tr key={s.id} className={s.isActive ? '' : 'opacity-60'}><td><b>{s.name}</b><span className="block text-xs text-muted">{s.code}</span></td><td>{titleCase(s.category)}</td><td className="text-right">{rs(s.price)}</td><td className="text-right">{s.taxRatePercent}%</td><td className="text-right"><button className="btn-ghost h-8 px-3 text-xs" onClick={() => setEdit(s)}>Edit</button></td></tr>)}</tbody></table>
        )}
      </div>
      {edit ? <ServiceModal base={base} s={edit === 'new' ? null : edit} onClose={(c) => { setEdit(null); if (c) void load(); }} /> : null}
    </>
  );
}

function ServiceModal({ base, s, onClose }: { base: string; s: Service | null; onClose: (changed: boolean) => void }) {
  const [f, setF] = useState({ code: s?.code ?? '', name: s?.name ?? '', category: s?.category ?? 'PROCEDURE', price: String(s?.price ?? ''), taxRatePercent: String(s?.taxRatePercent ?? '0'), isActive: s?.isActive ?? true });
  const act = useAction();
  const errs = fieldErrors(act.error);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const body = { name: f.name, category: f.category, price: Number(f.price), taxRatePercent: Number(f.taxRatePercent) };
      if (s) await api(`${base}/billing/services/${s.id}`, { method: 'PATCH', body: { ...body, isActive: f.isActive } });
      else await api(`${base}/billing/services`, { body: { ...body, code: f.code.toUpperCase() } });
      onClose(true);
    });
  };
  return (
    <Modal title={s ? `Edit ${s.name}` : 'Add service'} onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBox error={act.error} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Code" required disabled={Boolean(s)} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} error={errs.code} />
          <Select label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}</Select>
        </div>
        <Field label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errs.name} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Price ₹" type="number" min={0} step="0.01" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} error={errs.price} />
          <Field label="GST %" type="number" min={0} max={100} step="0.01" value={f.taxRatePercent} onChange={(e) => setF({ ...f, taxRatePercent: e.target.value })} />
        </div>
        {s ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label> : null}
        <p className="text-xs text-muted">Price changes apply to new invoice lines only; existing invoices keep their copied price.</p>
        <div className="flex justify-end"><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

interface OnlinePayment { id: string; status: 'CREATED' | 'PAID' | 'FAILED' | 'NEEDS_REVIEW'; amount: number; method: string | null; orderId: string; paymentId: string | null; invoiceNumber: string; patient: { fullName: string; globalPatientId: string }; receiptNumber: string | null; failureReason: string | null; createdAt: string; paidAt: string | null }

const ONLINE_BADGE: Record<OnlinePayment['status'], string> = { CREATED: 'bg-canvas text-muted', PAID: 'bg-success/10 text-success', FAILED: 'bg-canvas text-muted', NEEDS_REVIEW: 'bg-critical/10 text-critical' };
const ONLINE_LABEL: Record<OnlinePayment['status'], string> = { CREATED: 'Not paid', PAID: 'Paid', FAILED: 'Failed', NEEDS_REVIEW: 'Needs review' };

/** Online payments, with the ones money was taken for but could not be applied at the top. */
function OnlinePayments({ base }: { base: string }) {
  const [status, setStatus] = useState<'' | OnlinePayment['status']>('NEEDS_REVIEW');
  const [rows, setRows] = useState<OnlinePayment[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setRows(null);
    api<OnlinePayment[]>(`${base}/billing/online-payments${status ? `?status=${status}` : ''}`).then(setRows, setError);
  }, [base, status]);
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-end gap-3">
        <Select label="Show" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="NEEDS_REVIEW">Needs review</option>
          <option value="PAID">Paid</option>
          <option value="FAILED">Failed</option>
          <option value="CREATED">Started, not paid</option>
          <option value="">All</option>
        </Select>
        <p className="pb-2 text-sm text-muted">“Needs review” means the patient paid online but the bill had already been paid or changed. Refund it from the Razorpay dashboard, or apply it to the patient’s account, then note it on the bill.</p>
      </div>
      <ErrorBox error={error} />
      {rows === null ? <div className="card h-24 animate-pulse" /> : rows.length === 0 ? <Empty title={status === 'NEEDS_REVIEW' ? 'Nothing needs review' : 'No online payments'} /> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-canvas text-left text-xs uppercase text-muted"><tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Patient</th><th className="px-3 py-2">Bill</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Razorpay</th></tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2">{fmtDateTime(r.paidAt ?? r.createdAt)}</td>
                  <td className="px-3 py-2">{r.patient.fullName}<div className="font-mono text-xs text-muted">{r.patient.globalPatientId}</div></td>
                  <td className="px-3 py-2 font-mono text-xs">{r.invoiceNumber}{r.receiptNumber ? <div className="text-muted">{r.receiptNumber}</div> : null}</td>
                  <td className="px-3 py-2 text-right">{rs(r.amount)}</td>
                  <td className="px-3 py-2"><span className={`badge ${ONLINE_BADGE[r.status]}`}>{ONLINE_LABEL[r.status]}</span>{r.failureReason ? <div className="mt-1 max-w-xs text-xs text-muted">{r.failureReason}</div> : null}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.paymentId ?? r.orderId}{r.method ? <div className="text-muted">{titleCase(r.method)}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
