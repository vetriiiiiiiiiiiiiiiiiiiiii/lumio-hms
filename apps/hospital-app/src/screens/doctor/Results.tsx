import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { PRIORITY_BADGE, type LabOrder, type Priority, type RadOrder } from '../../lib/diagnostics';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, titleCase, useAction } from '../../components/ui';
import { ResultTable } from '../diagnostics/LabResults';
import type { Hospital } from '../Workspace';

interface Inbox {
  criticalAlerts: Array<{ id: string; raisedAt: string; parameterName: string; value: string; flag: string; testName: string; orderId: string; patient: { id: string; globalPatientId: string; fullName: string } }>;
  lab: Array<{ id: string; orderNumber: string; priority: Priority; createdAt: string; status: string; patient: { globalPatientId: string; fullName: string }; tests: string[]; abnormalValues: number }>;
  radiology: Array<{ id: string; orderNumber: string; reportNumber: string | null; serviceName: string; priority: Priority; verifiedAt: string | null; patient: { globalPatientId: string; fullName: string } }>;
}

/** Results waiting for the signed-in doctor: critical values first, then new lab and scan reports. */
export function Results({ hospital }: { hospital: Hospital }) {
  const [data, setData] = useState<Inbox | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<{ kind: 'lab' | 'rad'; id: string } | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Inbox>(`${base}/doctor/results`).then(setData).catch(setError), [base]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  const acknowledge = (id: string) => {
    const note = window.prompt('Acknowledge the critical result. Note what you did (optional):') ?? undefined;
    if (note === undefined) return;
    void act.run(async () => { await api(`${base}/lab-critical-alerts/${id}/acknowledge`, { body: { note: note || undefined } }); await load(); });
  };

  return (
    <div className="max-w-5xl">
      <PageHeader title="Results to review" subtitle="Verified results for tests you ordered. Refreshes every 30 seconds." />
      <ErrorBox error={error ?? act.error} />
      {data === null ? <div className="card h-40 animate-pulse" /> : (
        <div className="space-y-4">
          {data.criticalAlerts.length ? (
            <div className="card overflow-hidden border-critical/40">
              <div className="border-b border-line bg-critical/5 px-5 py-3"><h2 className="font-semibold text-critical">Critical values ({data.criticalAlerts.length})</h2></div>
              <ul className="divide-y divide-line">{data.criticalAlerts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                  <span><b>{a.patient.fullName}</b> <span className="text-muted">{a.patient.globalPatientId}</span><span className="block font-semibold text-critical">{a.parameterName}: {a.value} ({titleCase(a.flag)}) · {a.testName}</span><span className="text-xs text-muted">Raised {fmtDateTime(a.raisedAt)}</span></span>
                  <span className="flex gap-1"><button className="btn-ghost h-8 px-2 text-xs" onClick={() => setOpen({ kind: 'lab', id: a.orderId })}>Open</button><button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => acknowledge(a.id)}>Acknowledge</button></span>
                </li>
              ))}</ul>
            </div>
          ) : null}
          <div className="card overflow-hidden">
            <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">Lab results ({data.lab.length})</h2></div>
            {data.lab.length === 0 ? <Empty title="Nothing new" /> : (
              <table className="data"><thead><tr><th>Patient</th><th>Tests</th><th>Ordered</th><th /></tr></thead>
                <tbody>{data.lab.map((o) => (
                  <tr key={o.id}>
                    <td><b>{o.patient.fullName}</b><span className="block text-xs text-muted">{o.patient.globalPatientId}</span></td>
                    <td className="text-sm">{o.tests.join(', ')}{o.abnormalValues ? <span className="ml-1 badge bg-warning/15 text-ink">{o.abnormalValues} outside range</span> : null}</td>
                    <td className="text-xs">{o.orderNumber} <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span><span className="block text-muted">{fmtDateTime(o.createdAt)}</span></td>
                    <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpen({ kind: 'lab', id: o.id })}>Review</button></td>
                  </tr>
                ))}</tbody></table>
            )}
          </div>
          <div className="card overflow-hidden">
            <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">Scan reports ({data.radiology.length})</h2></div>
            {data.radiology.length === 0 ? <Empty title="Nothing new" /> : (
              <ul className="divide-y divide-line">{data.radiology.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm">
                  <span><b>{o.patient.fullName}</b> <span className="text-muted">{o.patient.globalPatientId}</span><span className="block">{o.serviceName} · {o.reportNumber} · verified {fmtDateTime(o.verifiedAt)}</span></span>
                  <button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpen({ kind: 'rad', id: o.id })}>Review</button>
                </li>
              ))}</ul>
            )}
          </div>
        </div>
      )}
      {open ? <ReviewModal hospital={hospital} kind={open.kind} id={open.id} onClose={() => setOpen(null)} onReviewed={() => { setOpen(null); void load(); }} /> : null}
    </div>
  );
}

function ReviewModal({ hospital, kind, id, onClose, onReviewed }: { hospital: Hospital; kind: 'lab' | 'rad'; id: string; onClose: () => void; onReviewed: () => void }) {
  const [order, setOrder] = useState<LabOrder | RadOrder | null>(null);
  const { busy, error, run } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const path = kind === 'lab' ? `${base}/lab-orders/${id}` : `${base}/radiology-orders/${id}`;
  useEffect(() => { void run(async () => setOrder(await api<LabOrder | RadOrder>(path))); }, [path, run]);
  return (
    <Modal wide title={order ? `${order.orderNumber} · ${order.patient.fullName}` : 'Results'} onClose={onClose}>
      <ErrorBox error={error} />
      {!order ? <div className="h-32 animate-pulse" /> : kind === 'lab' ? (
        <div className="space-y-3">{(order as LabOrder).items.filter((i) => i.status !== 'CANCELLED').map((i) => (
          <div key={i.id}><p className="text-sm font-medium">{i.testName} {i.shownVersion === null ? <span className="text-xs text-muted">· pending</span> : null}</p><ResultTable item={i} /></div>
        ))}</div>
      ) : (
        <div className="space-y-2 text-sm">{(order as RadOrder).reports.slice(-1).map((r) => (
          <div key={r.id}><p className="whitespace-pre-wrap">{r.findings}</p><p className="mt-2 font-medium">Impression: {r.impression}</p><p className="mt-1 text-xs text-muted">Verified by {r.verifiedBy} {fmtDateTime(r.verifiedAt)}</p></div>
        ))}</div>
      )}
      <div className="mt-4 flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Close</button><button className="btn-primary" disabled={busy || !order} onClick={async () => { if ((await run(() => api(`${path}/review`, { body: {} }))) !== undefined) onReviewed(); }}>Mark reviewed</button></div>
    </Modal>
  );
}
