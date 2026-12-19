import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, download } from '../../lib/api';
import { money, PRIORITY_BADGE, type LabOrder, type LabPackage, type LabTest, type Priority, type RadOrder, type RadService } from '../../lib/diagnostics';
import { ErrorBox, fmtDateTime, Modal, Select, titleCase, useAction } from '../../components/ui';
import { ITEM_STATUS, ResultTable } from '../diagnostics/LabResults';
import type { Hospital } from '../Workspace';

/** Investigations of one visit inside the consultation workspace: order, track and read verified results. */
export function Investigations({ hospital, visitId, canOrder, breakGlassReason }: { hospital: Hospital; visitId: string; canOrder: boolean; breakGlassReason?: string }) {
  const [data, setData] = useState<{ lab: LabOrder[]; radiology: RadOrder[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [modal, setModal] = useState<null | 'lab' | 'rad'>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => {
    const q = breakGlassReason ? `?breakGlassReason=${encodeURIComponent(breakGlassReason)}` : '';
    return api<{ lab: LabOrder[]; radiology: RadOrder[] }>(`${base}/visits/${visitId}/investigations${q}`).then(setData).catch(setError);
  }, [base, visitId, breakGlassReason]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  const empty = data && data.lab.length === 0 && data.radiology.length === 0;
  return (
    <div className="card p-4">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="font-semibold text-navy">Investigations</h3>
        {canOrder ? <span className="flex gap-2"><button className="btn-secondary h-8 px-3 text-xs" onClick={() => setModal('lab')}>Order lab tests</button><button className="btn-secondary h-8 px-3 text-xs" onClick={() => setModal('rad')}>Order scan</button></span> : null}
      </div>
      <ErrorBox error={error ?? act.error} />
      {data === null ? <div className="h-16 animate-pulse" /> : empty ? <p className="text-sm text-muted">None ordered.</p> : (
        <div className="space-y-3">
          {data.lab.map((o) => (
            <div key={o.id} className="rounded-md border border-line p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span><span className="font-mono font-semibold text-primary">{o.orderNumber}</span> <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span> <span className="text-muted">· {titleCase(o.status)}{o.reportNumber ? ` · ${o.reportNumber}` : ''}</span></span>
                {o.items.some((i) => i.shownVersion !== null) && !o.reviewed && canOrder ? <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => act.run(async () => { await api(`${base}/lab-orders/${o.id}/review`, { body: {} }); await load(); })}>Mark reviewed</button> : o.reviewed ? <span className="text-xs text-muted">Reviewed {fmtDateTime(o.reviewed.at)}</span> : null}
              </div>
              <ul className="mt-2 space-y-2">{o.items.map((i) => (
                <li key={i.id} className="text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={i.status === 'CANCELLED' ? 'text-muted line-through' : 'font-medium'}>{i.testName}</span>
                    <span className="flex items-center gap-2 text-xs text-muted">
                      {i.correctionInProgress ? <span className="badge bg-warning/15 text-ink">Correction in progress</span> : null}
                      {ITEM_STATUS[i.status] ?? i.status}
                      {canOrder && ['ORDERED', 'COLLECTED', 'RECEIVED', 'IN_PROCESS'].includes(i.status) && i.resultVersion === 1 ? (
                        <button className="text-primary underline" disabled={act.busy} onClick={() => { const reason = window.prompt('Why cancel this test?'); if (reason && reason.trim().length >= 5) void act.run(async () => { await api(`${base}/lab-order-items/${i.id}/cancel`, { body: { reason } }); await load(); }); }}>Cancel</button>
                      ) : null}
                    </span>
                  </div>
                  <ResultTable item={i} />
                </li>
              ))}</ul>
            </div>
          ))}
          {data.radiology.map((o) => {
            const report = o.reports.at(-1);
            return (
              <div key={o.id} className="rounded-md border border-line p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-mono font-semibold text-primary">{o.orderNumber}</span> {o.service.name} <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span> <span className="text-muted">· {titleCase(o.status)}{o.scheduledAt && o.status === 'SCHEDULED' ? ` for ${fmtDateTime(o.scheduledAt)}` : ''}</span></span>
                  <span className="flex gap-1">
                    {report && !o.reviewed && canOrder ? <button className="btn-ghost h-7 px-2 text-xs" disabled={act.busy} onClick={() => act.run(async () => { await api(`${base}/radiology-orders/${o.id}/review`, { body: {} }); await load(); })}>Mark reviewed</button> : null}
                    {canOrder && ['ORDERED', 'SCHEDULED'].includes(o.status) ? <button className="btn-ghost h-7 px-2 text-xs" onClick={() => { const reason = window.prompt('Why cancel this examination?'); if (reason && reason.trim().length >= 5) void act.run(async () => { await api(`${base}/radiology-orders/${o.id}/cancel`, { body: { reason } }); await load(); }); }}>Cancel</button> : null}
                  </span>
                </div>
                {report ? (
                  <div className="mt-2 rounded-md bg-canvas p-2">
                    {o.correctionInProgress ? <p className="mb-1 text-xs text-warning">A correction is in progress; this is the last verified version.</p> : null}
                    {report.findings ? <p className="whitespace-pre-wrap"><span className="text-xs text-muted">Findings: </span>{report.findings}</p> : null}
                    <p className="mt-1 whitespace-pre-wrap font-medium"><span className="text-xs font-normal text-muted">Impression: </span>{report.impression}</p>
                    <p className="mt-1 text-xs text-muted">{o.reportNumber} · verified by {report.verifiedBy} {fmtDateTime(report.verifiedAt)}</p>
                  </div>
                ) : null}
                {o.attachments.length ? <p className="mt-1 text-xs">{o.attachments.map((a) => <button key={a.id} className="mr-2 text-primary underline" onClick={() => act.run(() => download(`${base}/radiology-attachments/${a.id}/download${breakGlassReason ? `?breakGlassReason=${encodeURIComponent(breakGlassReason)}` : ''}`, a.fileName))}>{a.fileName}</button>)}</p> : null}
              </div>
            );
          })}
        </div>
      )}
      {modal === 'lab' ? <OrderLab hospital={hospital} visitId={visitId} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'rad' ? <OrderScan hospital={hospital} visitId={visitId} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
    </div>
  );
}

function PriorityPicker({ value, onChange }: { value: Priority; onChange: (p: Priority) => void }) {
  return (
    <Select label="Priority" name="priority" value={value} onChange={(e) => onChange(e.target.value as Priority)}>
      <option value="ROUTINE">Routine</option>
      <option value="URGENT">Urgent</option>
      <option value="STAT">STAT (immediately)</option>
    </Select>
  );
}

function OrderLab({ hospital, visitId, onClose, onDone }: { hospital: Hospital; visitId: string; onClose: () => void; onDone: () => void }) {
  const [tests, setTests] = useState<LabTest[]>([]);
  const [packages, setPackages] = useState<LabPackage[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedPkg, setPickedPkg] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [priority, setPriority] = useState<Priority>('ROUTINE');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  useEffect(() => {
    void run(async () => {
      const [t, p] = await Promise.all([api<LabTest[]>(`${base}/lab/tests`), api<LabPackage[]>(`${base}/lab/packages`)]);
      setTests(t);
      setPackages(p);
    });
  }, [base, run]);
  const shown = useMemo(() => tests.filter((t) => !q || `${t.name} ${t.code} ${t.category}`.toLowerCase().includes(q.toLowerCase())), [tests, q]);
  const toggle = (set: Set<string>, id: string, fn: (s: Set<string>) => void) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); fn(n); };
  const total = [...picked].reduce((s, id) => s + (tests.find((t) => t.id === id)?.price ?? 0), 0) + [...pickedPkg].reduce((s, id) => s + (packages.find((p) => p.id === id)?.price ?? 0), 0);
  return (
    <Modal wide title="Order lab tests" onClose={onClose}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        {packages.length ? (
          <div>
            <p className="field-label">Packages</p>
            <div className="flex flex-wrap gap-2">{packages.map((p) => (
              <label key={p.id} className={`cursor-pointer rounded-md border px-2 py-1 text-sm ${pickedPkg.has(p.id) ? 'border-primary bg-primary-subtle' : 'border-line'}`} title={p.tests.map((t) => t.name).join(', ')}>
                <input type="checkbox" className="mr-1" checked={pickedPkg.has(p.id)} onChange={() => toggle(pickedPkg, p.id, setPickedPkg)} />{p.name} · {money(p.price)}
              </label>
            ))}</div>
          </div>
        ) : null}
        <input className="field-input" placeholder="Search tests" aria-label="Search tests" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="max-h-64 overflow-y-auto rounded-md border border-line">
          {shown.map((t) => (
            <label key={t.id} className="flex cursor-pointer items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-sm last:border-0 hover:bg-canvas">
              <span><input type="checkbox" className="mr-2" checked={picked.has(t.id)} onChange={() => toggle(picked, t.id, setPicked)} />{t.name} <span className="text-xs text-muted">{t.category} · {t.specimenType}</span></span>
              <span className="text-xs text-muted">{money(t.price)}</span>
            </label>
          ))}
          {shown.length === 0 ? <p className="p-3 text-sm text-muted">No tests match.</p> : null}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <PriorityPicker value={priority} onChange={setPriority} />
          <div><label className="field-label" htmlFor="lab-notes">Clinical notes (optional)</label><input id="lab-notes" className="field-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. On anticoagulants" /></div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted">{picked.size + pickedPkg.size} selected · {money(total)}</span>
          <span className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy || picked.size + pickedPkg.size === 0} onClick={async () => { if ((await run(() => api(`${base}/visits/${visitId}/lab-orders`, { body: { testIds: [...picked], packageIds: [...pickedPkg], priority, clinicalNotes: notes || undefined } }))) !== undefined) onDone(); }}>Place order</button>
          </span>
        </div>
      </div>
    </Modal>
  );
}

function OrderScan({ hospital, visitId, onClose, onDone }: { hospital: Hospital; visitId: string; onClose: () => void; onDone: () => void }) {
  const [services, setServices] = useState<RadService[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [priority, setPriority] = useState<Priority>('ROUTINE');
  const [indication, setIndication] = useState('');
  const { busy, error, run } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  useEffect(() => { void run(async () => setServices(await api<RadService[]>(`${base}/radiology/services`))); }, [base, run]);
  return (
    <Modal title="Order imaging" onClose={onClose}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <div className="max-h-64 overflow-y-auto rounded-md border border-line">
          {services.map((s) => (
            <label key={s.id} className="flex cursor-pointer items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-sm last:border-0 hover:bg-canvas">
              <span><input type="checkbox" className="mr-2" checked={picked.has(s.id)} onChange={() => { const n = new Set(picked); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); setPicked(n); }} />{s.name} <span className="text-xs text-muted">{titleCase(s.modality)}</span></span>
              <span className="text-xs text-muted">{money(s.price)}</span>
            </label>
          ))}
          {services.length === 0 ? <p className="p-3 text-sm text-muted">No examinations in the catalogue yet.</p> : null}
        </div>
        <div><label className="field-label" htmlFor="indication">Clinical indication</label><textarea id="indication" className="field-input h-16 py-2" value={indication} onChange={(e) => setIndication(e.target.value)} placeholder="Why the scan is needed; what to look for" /></div>
        <PriorityPicker value={priority} onChange={setPriority} />
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || picked.size === 0 || indication.trim().length < 3} onClick={async () => { if ((await run(() => api(`${base}/visits/${visitId}/radiology-orders`, { body: { serviceIds: [...picked], priority, clinicalIndication: indication } }))) !== undefined) onDone(); }}>Place order</button></div>
      </div>
    </Modal>
  );
}
