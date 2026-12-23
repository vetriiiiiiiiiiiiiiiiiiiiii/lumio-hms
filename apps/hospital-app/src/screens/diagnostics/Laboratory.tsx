import { useCallback, useEffect, useState } from 'react';
import { SavedCopy } from '../../components/SavedCopy';
import { DocInfoLine } from '../../components/DocInfo';
import { PrintButtons } from '../../components/PrintButtons';
import { useLiveRefresh } from '../../lib/live';
import { api } from '../../lib/api';
import { FLAG_MARK, FLAG_STYLE, PRIORITY_BADGE, type LabItem, type LabOrder, type Priority } from '../../lib/diagnostics';
import { age, Empty, ErrorBox, fmtDateTime, Modal, PageHeader, Tabs, titleCase, useAction } from '../../components/ui';
import { ITEM_STATUS, ResultTable } from './LabResults';
import type { Hospital } from '../Workspace';

type Stage = 'collect' | 'receive' | 'enter' | 'verify' | 'release' | 'done';
interface Row {
  id: string;
  orderNumber: string;
  priority: Priority;
  createdAt: string;
  status: string;
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  orderedBy: string;
  openCriticalAlerts: number;
  samples: Array<{ id: string; sampleNumber: string; specimenType: string; status: string }>;
  items: Array<{ id: string; testName: string; status: string; specimenType: string; inStage: boolean }>;
}

/** The lab bench: STAT first, by stage of work. Each order opens into its samples and result entry. */
export function Laboratory({ hospital }: { hospital: Hospital }) {
  const p = hospital.permissions;
  const tabs = [
    p.includes('lab.sample.manage') ? { id: 'collect' as Stage, label: 'Collect' } : null,
    p.includes('lab.sample.manage') ? { id: 'receive' as Stage, label: 'Receive' } : null,
    p.includes('lab.result.enter') ? { id: 'enter' as Stage, label: 'Enter results' } : null,
    p.includes('lab.result.verify') ? { id: 'verify' as Stage, label: 'Check & release' } : null,
    p.includes('lab.report.release') ? { id: 'release' as Stage, label: 'Release' } : null,
    { id: 'done' as Stage, label: 'Done today' },
  ].filter(Boolean) as Array<{ id: Stage; label: string }>;
  const [stage, setStage] = useState<Stage>(tabs[0]!.id);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [alerts, setAlerts] = useState<Array<{ id: string; parameterName: string; value: string; testName: string; order: { id: string; orderNumber: string }; patient: { fullName: string; globalPatientId: string }; doctor: { fullName: string }; raisedAt: string }>>([]);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(async () => {
    try {
      const [r, a] = await Promise.all([api<Row[]>(`${base}/lab/worklist?stage=${stage}${q ? `&q=${encodeURIComponent(q)}` : ''}`), api<typeof alerts>(`${base}/lab/critical-alerts`)]);
      setRows(r);
      setAlerts(a);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [base, stage, q]);
  useLiveRefresh(['lab'], load);
  useEffect(() => {
    setRows(null);
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div className="max-w-6xl">
      <PageHeader title="Laboratory" subtitle="STAT and urgent orders first. Refreshes every 20 seconds." actions={<input className="field-input w-64" placeholder="Order, sample, patient or ID" aria-label="Search orders" value={q} onChange={(e) => setQ(e.target.value)} />} />
      {alerts.length ? (
        <div className="card mb-4 border-critical/40 p-3 text-sm">
          <p className="mb-1 font-semibold text-critical">Critical results not yet acknowledged by the doctor ({alerts.length}) — phone the doctor</p>
          <ul className="space-y-0.5">{alerts.map((a) => <li key={a.id}><b>{a.patient.fullName}</b> {a.patient.globalPatientId} · {a.parameterName} {a.value} ({a.testName}) · {a.doctor.fullName} · since {fmtDateTime(a.raisedAt)}</li>)}</ul>
        </div>
      ) : null}
      <Tabs value={stage} onChange={setStage} tabs={tabs} />
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="Nothing waiting here" /> : (
          <table className="data"><thead><tr><th>Order</th><th>Patient</th><th>Tests</th><th>Samples</th><th /></tr></thead>
            <tbody>{rows.map((o) => (
              <tr key={o.id}>
                <td><span className="font-mono font-semibold text-primary">{o.orderNumber}</span> <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span><span className="block text-xs text-muted">{fmtDateTime(o.createdAt)} · {o.orderedBy}</span></td>
                <td><b>{o.patient.fullName}</b><span className="block text-xs text-muted">{o.patient.globalPatientId} · {age(o.patient.dateOfBirth)} y{o.patient.gender ? ` · ${titleCase(o.patient.gender)}` : ''}</span></td>
                <td className="text-sm">{o.items.map((i) => <span key={i.id} className={`mr-2 inline-block ${i.inStage ? '' : 'text-muted'}`}>{i.testName}<span className="text-xs text-muted"> ({ITEM_STATUS[i.status] ?? i.status})</span></span>)}</td>
                <td className="text-xs">{o.samples.map((s) => <span key={s.id} className="block font-mono">{s.sampleNumber} <span className="font-sans text-muted">{s.specimenType}</span></span>)}</td>
                <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpenId(o.id)}>Open</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {openId ? <LabOrderModal hospital={hospital} orderId={openId} onClose={() => { setOpenId(null); void load(); }} /> : null}
    </div>
  );
}

function LabOrderModal({ hospital, orderId, onClose }: { hospital: Hospital; orderId: string; onClose: () => void }) {
  const [order, setOrder] = useState<LabOrder | null>(null);
  const [printing, setPrinting] = useState(false);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const p = hospital.permissions;
  useEffect(() => { void act.run(async () => setOrder(await api<LabOrder>(`${base}/lab-orders/${orderId}`))); }, [base, orderId, act.run]);
  const call = (path: string, body: unknown = {}, method?: string) => act.run(async () => {
    const res = await api<LabOrder | { order: LabOrder }>(`${base}${path}`, { body, method });
    setOrder('order' in res ? res.order : res);
  });
  const reason = (label: string) => {
    const r = window.prompt(label);
    return r && r.trim().length >= 5 ? r.trim() : null;
  };

  if (!order) return <Modal wide title="Lab order" onClose={onClose}><ErrorBox error={act.error} /><div className="h-40 animate-pulse" /></Modal>;
  const toCollect = order.items.filter((i) => i.status === 'ORDERED');
  const specimens = [...new Set(toCollect.map((i) => i.specimenType))];
  return (
    <Modal wide title={`${order.orderNumber} · ${order.patient.fullName}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-muted">{order.patient.globalPatientId} · {age(order.patient.dateOfBirth)} y{order.patient.gender ? ` · ${titleCase(order.patient.gender)}` : ''} · ordered by {order.orderedBy.fullName} {fmtDateTime(order.createdAt)} <span className={`badge ${PRIORITY_BADGE[order.priority]}`}>{titleCase(order.priority)}</span>{order.clinicalNotes ? <span className="block">Notes: {order.clinicalNotes}</span> : null}</p>
        <ErrorBox error={act.error} />

        {p.includes('lab.sample.manage') && specimens.length ? (
          <div className="rounded-md border border-line p-3">
            <p className="mb-2 text-sm font-semibold text-navy">Collect samples</p>
            {specimens.map((sp) => {
              const items = toCollect.filter((i) => i.specimenType === sp);
              return (
                <div key={sp} className="flex items-center justify-between gap-2 py-1 text-sm">
                  <span><b>{sp}</b> — {items.map((i) => i.testName).join(', ')}</span>
                  <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => call(`/lab-orders/${order.id}/samples`, { itemIds: items.map((i) => i.id), specimenType: sp })}>Collect</button>
                </div>
              );
            })}
          </div>
        ) : null}

        {order.samples.length ? (
          <div className="rounded-md border border-line p-3">
            <p className="mb-1 text-sm font-semibold text-navy">Samples</p>
            <ul className="space-y-1 text-sm">{order.samples.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className={s.status === 'REJECTED' ? 'text-muted line-through' : ''}><span className="font-mono font-semibold">{s.sampleNumber}</span> {s.specimenType} · {titleCase(s.status)} · collected {fmtDateTime(s.collectedAt)} by {s.collectedBy}{s.rejectionReason ? ` · ${s.rejectionReason}` : ''}</span>
                {p.includes('lab.sample.manage') && s.status !== 'REJECTED' ? (
                  <span className="flex gap-1">
                    {s.status === 'COLLECTED' ? <button className="btn-primary h-7 px-2 text-xs" disabled={act.busy} onClick={() => call(`/lab-samples/${s.id}/receive`)}>Receive</button> : null}
                    <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => { const r = reason('Why reject this sample? (e.g. haemolysed, clotted, insufficient)'); if (r) void call(`/lab-samples/${s.id}/reject`, { reason: r }); }}>Reject</button>
                  </span>
                ) : null}
              </li>
            ))}</ul>
          </div>
        ) : null}

        {order.items.map((i) => <ItemPanel key={i.id} hospital={hospital} item={i} onChanged={setOrder} reason={reason} />)}

        <div className="flex flex-wrap justify-end gap-2">
          {p.includes('lab.report.release') && order.items.some((i) => i.status === 'VERIFIED') ? <button className="btn-primary" disabled={act.busy} onClick={() => call(`/lab-orders/${order.id}/release`)}>Release verified results</button> : null}
          <button className="btn-secondary" onClick={() => setPrinting(true)}>Print report</button>
          <button className="btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
      {printing ? <PrintLabReport hospital={hospital} order={order} onClose={() => setPrinting(false)} /> : null}
    </Modal>
  );
}

function ItemPanel({ hospital, item, onChanged, reason }: { hospital: Hospital; item: LabItem; onChanged: (o: LabOrder) => void; reason: (label: string) => string | null }) {
  const p = hospital.permissions;
  const base = `/hospitals/${hospital.hospitalId}`;
  const [values, setValues] = useState<Record<string, { value: string; abnormal?: boolean; comment?: string }>>(() => Object.fromEntries(item.results.map((r) => [r.parameterId, { value: r.value, abnormal: r.flag === 'ABNORMAL', comment: r.comment ?? undefined }])));
  useEffect(() => setValues(Object.fromEntries(item.results.map((r) => [r.parameterId, { value: r.value, abnormal: r.flag === 'ABNORMAL', comment: r.comment ?? undefined }]))), [item]);
  const act = useAction();
  const call = (path: string, body: unknown = {}, method?: string) => act.run(async () => onChanged(await api<LabOrder>(`${base}${path}`, { body, method })));
  const editable = p.includes('lab.result.enter') && ['RECEIVED', 'IN_PROCESS'].includes(item.status);
  // One lab person can finish the job: submit, check and release in one step.
  const canFinish = p.includes('lab.result.verify') && p.includes('lab.report.release');
  const save = (submit: boolean, finish = false) => {
    const results = (item.parameters ?? []).filter((pr) => values[pr.id]?.value?.trim()).map((pr) => ({ parameterId: pr.id, value: values[pr.id]!.value, comment: values[pr.id]!.comment || undefined, abnormal: pr.valueType === 'TEXT' ? Boolean(values[pr.id]!.abnormal) : undefined }));
    if (results.length === 0) return;
    if (finish && !window.confirm(`Release ${item.testName} now? The doctor and the patient will see these values.`)) return;
    void act.run(async () => {
      const saved = await api<LabOrder>(`${base}/lab-order-items/${item.id}/results`, { body: { results, submit }, method: 'PUT' });
      onChanged(saved);
      if (finish) onChanged(await api<LabOrder>(`${base}/lab-order-items/${item.id}/verify`, { body: { release: true } }));
    });
  };
  const byParam = new Map(item.results.map((r) => [r.parameterId, r]));
  return (
    <div className="rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm"><b className={item.status === 'CANCELLED' ? 'text-muted line-through' : 'text-navy'}>{item.testName}</b> <span className="text-xs text-muted">· {ITEM_STATUS[item.status] ?? item.status}{item.resultVersion > 1 ? ` · version ${item.resultVersion}` : ''}{item.package ? ` · ${item.package.name}` : ''}</span></p>
        <span className="flex flex-wrap gap-1">
          {item.status === 'RESULTED' && p.includes('lab.result.verify') ? (
            <>
              <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => { const r = reason('What needs re-checking?'); if (r) void call(`/lab-order-items/${item.id}/send-back`, { reason: r }); }}>Send back</button>
              <button className="btn-secondary h-7 px-2 text-xs" disabled={act.busy} onClick={() => call(`/lab-order-items/${item.id}/verify`, {})}>Verify</button>
              {p.includes('lab.report.release') ? <button className="btn-primary h-7 px-2 text-xs" disabled={act.busy} onClick={() => call(`/lab-order-items/${item.id}/verify`, { release: true })}>Verify & release</button> : null}
            </>
          ) : null}
          {['VERIFIED', 'RELEASED'].includes(item.status) && p.includes('lab.result.verify') ? <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => { const r = reason('Reason for the correction (kept on record)'); if (r) void call(`/lab-order-items/${item.id}/correct`, { reason: r }); }}>Correct</button> : null}
          {p.includes('lab.sample.manage') && ['ORDERED', 'COLLECTED', 'RECEIVED', 'IN_PROCESS'].includes(item.status) && item.resultVersion === 1 ? <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => { const r = reason('Why cancel this test?'); if (r) void call(`/lab-order-items/${item.id}/cancel`, { reason: r }); }}>Cancel test</button> : null}
        </span>
      </div>
      <ErrorBox error={act.error} />
      {item.correctionReason && item.resultVersion > 1 ? <p className="text-xs text-warning">Correction: {item.correctionReason}</p> : null}
      {item.verifications.filter((v) => !v.approved && v.version === item.resultVersion).slice(-1).map((v) => <p key={v.at} className="text-xs text-critical">Sent back by {v.by}: {v.comment}</p>)}
      {editable && item.parameters ? (
        <div className="mt-2 space-y-1.5">
          {item.parameters.map((pr) => {
            const saved = byParam.get(pr.id);
            const v = values[pr.id] ?? { value: '' };
            const set = (patch: Partial<typeof v>) => setValues({ ...values, [pr.id]: { ...v, ...patch } });
            return (
              <div key={pr.id} className="grid grid-cols-[minmax(0,180px)_140px_minmax(0,1fr)] items-center gap-2 text-sm">
                <label htmlFor={`v-${item.id}-${pr.id}`}>{pr.name}{pr.unit ? <span className="text-xs text-muted"> ({pr.unit})</span> : null}</label>
                {pr.valueType === 'OPTION' ? (
                  <select id={`v-${item.id}-${pr.id}`} className="field-input h-8" value={v.value} onChange={(e) => set({ value: e.target.value })}><option value="">—</option>{pr.options.map((o) => <option key={o}>{o}</option>)}</select>
                ) : (
                  <input id={`v-${item.id}-${pr.id}`} className="field-input h-8" inputMode={pr.valueType === 'NUMERIC' ? 'decimal' : 'text'} value={v.value} onChange={(e) => set({ value: e.target.value })} />
                )}
                <span className="flex items-center gap-2 text-xs text-muted">
                  {pr.referenceText ? <span>Ref {pr.referenceText}</span> : null}
                  {saved ? <span className={FLAG_STYLE[saved.flag]}>{saved.flag === 'NORMAL' ? 'saved' : titleCase(saved.flag)}</span> : null}
                  {pr.valueType === 'TEXT' ? <label className="flex items-center gap-1"><input type="checkbox" checked={Boolean(v.abnormal)} onChange={(e) => set({ abnormal: e.target.checked })} />abnormal</label> : null}
                </span>
              </div>
            );
          })}
          <div className="flex justify-end gap-2 pt-1"><button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => save(false)}>Save</button><button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => save(true, canFinish)}>{canFinish ? 'Submit & release report' : 'Submit for checking'}</button></div>
        </div>
      ) : (
        <ResultTable item={item} />
      )}
    </div>
  );
}

/** Printable report. Anything not yet verified is marked as such and is not part of the final report. */
function PrintLabReport({ hospital, order, onClose }: { hospital: Hospital; order: LabOrder; onClose: () => void }) {
  const final = order.items.filter((i) => i.status !== 'CANCELLED').every((i) => ['VERIFIED', 'RELEASED'].includes(i.status));
  return (
    <Modal wide title="Lab report" onClose={onClose}>
      <div className="print-area relative bg-white text-[13px] text-ink">
        {!final ? <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-4xl font-bold uppercase text-critical/20">Interim — not final</div> : null}
        <header className="flex items-start justify-between border-b-2 border-primary pb-2">
          <div><p className="text-lg font-bold text-navy">{hospital.name}</p><p className="text-xs text-muted">Laboratory report</p></div>
          <div className="text-right text-xs"><p className="font-mono font-semibold">{order.reportNumber ?? order.orderNumber}</p><p>Order {order.orderNumber}</p><p>{fmtDateTime(order.createdAt)}</p></div>
        </header>
        <p className="border-b border-line py-2 text-xs"><b>{order.patient.fullName}</b> · {order.patient.globalPatientId} · DOB {order.patient.dateOfBirth}{order.patient.gender ? ` · ${order.patient.gender.toLowerCase()}` : ''} · referred by {order.orderedBy.fullName}</p>
        {order.items.filter((i) => i.status !== 'CANCELLED').map((i) => (
          <section key={i.id} className="mt-3">
            <p className="font-semibold text-navy">{i.testName}{!['VERIFIED', 'RELEASED'].includes(i.status) ? <span className="ml-2 text-xs font-normal text-critical">not verified</span> : null}</p>
            {i.results.length === 0 ? <p className="text-xs text-muted">Result pending.</p> : <table className="w-full text-left">
              <thead><tr className="border-b border-line text-xs text-muted"><th className="py-1">Parameter</th><th>Result</th><th>Unit</th><th>Reference</th></tr></thead>
              <tbody>{i.results.map((r) => <tr key={r.id} className="border-b border-line/60"><td className="py-1">{r.name}</td><td className={FLAG_STYLE[r.flag]}>{r.value} {FLAG_MARK[r.flag]}</td><td>{r.unit ?? ''}</td><td>{r.referenceText ?? ''}</td></tr>)}</tbody>
            </table>}
            {i.verifications.filter((v) => v.approved && v.version === i.resultVersion).slice(-1).map((v) => <p key={v.at} className="mt-1 text-xs text-muted">Verified by {v.by}, {fmtDateTime(v.at)}{i.resultVersion > 1 ? ` · corrected report (version ${i.resultVersion})` : ''}</p>)}
          </section>
        ))}
        <p className="mt-6 text-[11px] text-muted">L/H: below/above reference range. LL/HH: critical. Reference ranges are set by the laboratory. Generated by Lumio HMS.</p>
        <DocInfoLine hospitalId={hospital.hospitalId} />
      </div>
      <div className="no-print mt-4 flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Close</button><SavedCopy hospitalId={hospital.hospitalId} sourceId={order.id} kind="LAB_REPORT" /><PrintButtons name={`Lab report ${order.orderNumber}`} /></div>
    </Modal>
  );
}
