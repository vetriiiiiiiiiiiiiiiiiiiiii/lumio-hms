import { useCallback, useEffect, useState } from 'react';
import { useLiveRefresh } from '../../lib/live';
import { api } from '../../lib/api';
import { DISP_STYLE, LINE_STYLE, rs, type Assist, type Dispensation, type Suggestion, type Warehouse } from '../../lib/pharmacy';
import { age, Empty, ErrorBox, fmtDateTime, fmtTime, Modal, PageHeader, Tabs, titleCase, useAction } from '../../components/ui';
import { LabelModal } from './Labels';
import { byTray, canSetTray, TrayModal } from './Tray';
import type { Hospital } from '../Workspace';

type Status = 'waiting' | 'READY' | 'DISPENSED' | 'CANCELLED';
interface Incoming { prescriptionId: string; prescriptionNumber: string; finalizedAt: string | null; patient: { fullName: string; globalPatientId: string }; prescriber: string; visitNumber: string; lines: number }
interface Queue { incoming: Incoming[]; dispensations: Dispensation[] }

/** Pharmacy counter: finalized prescriptions arrive, get a token, are prepared FEFO and handed over. */
export function Pharmacy({ hospital }: { hospital: Hospital }) {
  const [status, setStatus] = useState<Status>('waiting');
  const [q, setQ] = useState('');
  const [data, setData] = useState<Queue | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const canToken = hospital.permissions.includes('pharmacy.token.manage');
  const load = useCallback(() => api<Queue>(`${base}/pharmacy/queue?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => { setData(r); setError(null); }).catch(setError), [base, status, q]);
  useLiveRefresh(['pharmacy', 'clinical'], load);
  useEffect(() => {
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { api<Warehouse[]>(`${base}/warehouses`).then((w) => setWarehouses(w.filter((x) => x.mine && x.type === 'PHARMACY'))).catch(() => undefined); }, [base]);
  const issue = (prescriptionId: string) => act.run(async () => {
    const d = await api<Dispensation>(`${base}/pharmacy/dispensations`, { body: { prescriptionId, warehouseId: warehouses[0]?.id } });
    setOpenId(d.id);
    await load();
  });
  return (
    <div className="max-w-6xl">
      <PageHeader title="Pharmacy" subtitle="Tokens are numbered per day. Stock is reserved earliest-expiry first; expired batches are never used."
        actions={<input className="field-input w-64" placeholder="Patient name or ID" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />} />
      <ErrorBox error={error ?? act.error} />
      {status === 'waiting' && data?.incoming.length ? (
        <div className="card mb-4 overflow-hidden">
          <p className="border-b border-line px-4 py-2 text-sm font-medium">New prescriptions ({data.incoming.length})</p>
          <table className="data"><tbody>{data.incoming.map((p) => (
            <tr key={p.prescriptionId}>
              <td><b>{p.patient.fullName}</b><span className="block text-xs text-muted">{p.patient.globalPatientId} · {p.visitNumber}</span></td>
              <td className="text-sm">{p.prescriber}<span className="block text-xs text-muted"><span className="font-mono">{p.prescriptionNumber}</span> · {p.lines} medicine{p.lines === 1 ? '' : 's'}</span></td>
              <td className="text-sm text-muted">{p.finalizedAt ? fmtDateTime(p.finalizedAt) : ''}</td>
              <td className="text-right">{canToken ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void issue(p.prescriptionId)}>Issue token</button> : null}</td>
            </tr>
          ))}</tbody></table>
        </div>
      ) : null}
      <Tabs value={status} onChange={setStatus} tabs={[{ id: 'waiting', label: 'Waiting' }, { id: 'READY', label: 'Ready to collect' }, { id: 'DISPENSED', label: 'Collected' }, { id: 'CANCELLED', label: 'Cancelled' }]} />
      <div className="card overflow-hidden">
        {data === null ? <div className="h-32 animate-pulse" /> : data.dispensations.length === 0 ? <Empty title="No tokens here" body={status === 'waiting' ? 'Issue a token for a new prescription above.' : undefined} /> : (
          <table className="data"><thead><tr><th>Token</th><th>Patient</th><th>Prescription</th><th>Status</th><th /></tr></thead>
            <tbody>{data.dispensations.map((d) => (
              <tr key={d.id}>
                <td><span className="text-lg font-semibold">{d.token}</span><span className="block text-xs text-muted">{fmtTime(d.createdAt)}</span></td>
                <td><b>{d.patient.fullName}</b><span className="block text-xs text-muted">{d.patient.globalPatientId} · {age(d.patient.dateOfBirth)} y</span></td>
                <td className="text-sm">{d.prescription.prescriber}<span className="block text-xs text-muted">{d.items.length} medicine{d.items.length === 1 ? '' : 's'} · <span className="font-mono">{d.dispenseNumber}</span></span></td>
                <td><span className={`badge ${DISP_STYLE[d.status]}`}>{d.status === 'QUEUED' ? 'To prepare' : d.status === 'READY' ? 'Ready' : titleCase(d.status)}</span></td>
                <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpenId(d.id)}>Open</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {openId ? <DispModal hospital={hospital} id={openId} onClose={() => { setOpenId(null); void load(); }} /> : null}
    </div>
  );
}

interface Plan { medicineId: string; quantity: string; note: string; allergyChecked?: boolean }

function DispModal({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [d, setD] = useState<Dispensation | null>(null);
  const [sugg, setSugg] = useState<Record<string, Suggestion[]>>({});
  const [assist, setAssist] = useState<Assist | null>(null);
  const [labels, setLabels] = useState(false);
  const [identityChecked, setIdentityChecked] = useState(false);
  const [counselled, setCounselled] = useState(false);
  const [plan, setPlan] = useState<Record<string, Plan>>({});
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const take = (x: Dispensation) => {
    setD(x);
    setPlan(Object.fromEntries(x.items.map((i) => [i.id, { medicineId: i.medicine?.id ?? '', quantity: String(i.status === 'PENDING' ? i.quantityRequested ?? '' : i.quantityReserved), note: i.note ?? '' }])));
  };
  useEffect(() => {
    void act.run(async () => {
      const x = await api<Dispensation>(`${base}/pharmacy/dispensations/${id}`);
      const [s, a] = await Promise.all([
        api<Record<string, Suggestion[]>>(`${base}/pharmacy/dispensations/${id}/suggestions`),
        api<Assist>(`${base}/pharmacy/dispensations/${id}/assist`),
      ]);
      setSugg(s);
      setAssist(a);
      take(x);
      setPlan((cur) => Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, { ...v, medicineId: v.medicineId || s[k]?.[0]?.id || '', quantity: v.quantity || String(a.items[k]?.courseQuantity ?? '') }])));
    });
  }, [base, id]);
  const [trayFor, setTrayFor] = useState<Suggestion | null>(null);
  const reloadTrays = () => void act.run(async () => setSugg(await api<Record<string, Suggestion[]>>(`${base}/pharmacy/dispensations/${id}/suggestions`)));
  if (!d) return <Modal title="Pharmacy token" onClose={onClose}><ErrorBox error={act.error} /><div className="h-24 animate-pulse" /></Modal>;
  const editable = (d.status === 'QUEUED' || d.status === 'READY') && can('pharmacy.dispense');
  const prepare = () => act.run(async () => take(await api<Dispensation>(`${base}/pharmacy/dispensations/${id}/prepare`, {
    body: { items: d.items.map((i) => { const p = plan[i.id]!; const n = Number(p.quantity || 0); return { itemId: i.id, medicineId: n > 0 ? p.medicineId || undefined : undefined, quantity: n, note: p.note || undefined, allergyChecked: p.allergyChecked || undefined }; }) },
  })));
  const dispense = () => act.run(async () => take(await api<Dispensation>(`${base}/pharmacy/dispensations/${id}/dispense`, { body: { identityChecked, counselled } })));
  const cancel = () => {
    const reason = window.prompt('Why is this token being cancelled? (at least 5 characters)');
    if (!reason || reason.trim().length < 5) return;
    void act.run(async () => take(await api<Dispensation>(`${base}/pharmacy/dispensations/${id}/cancel`, { body: { reason: reason.trim() } })));
  };
  const chosen = (itemId: string) => (sugg[itemId] ?? []).find((o) => o.id === plan[itemId]?.medicineId) ?? null;
  const conflict = (itemId: string) => {
    const a = assist?.items[itemId]?.allergens ?? [];
    const label = ` ${(chosen(itemId)?.label ?? '').toLowerCase()} `;
    return [...new Set([...a, ...(assist?.allergies ?? []).map((x) => x.allergen).filter((x) => label.includes(x.toLowerCase()))])];
  };
  const undecided = d.items.filter((i) => (plan[i.id]?.quantity ?? '') === '').length;
  const uncheckedAllergy = d.items.some((i) => Number(plan[i.id]?.quantity || 0) > 0 && conflict(i.id).length > 0 && !plan[i.id]?.allergyChecked);
  const open = d.status === 'QUEUED' || d.status === 'READY';
  const walk = [...new Set(d.items.map((i) => chosen(i.id)?.tray).filter((t): t is string => Boolean(t)))].sort(byTray);
  const total = d.items.reduce((s, i) => s + i.amount, 0);
  return (
    <Modal wide title={`Token ${d.token} · ${d.patient.fullName}`} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">{d.patient.globalPatientId} · {age(d.patient.dateOfBirth)} y · prescribed by {d.prescription.prescriber} · <span className="font-mono">{d.dispenseNumber}</span> · {d.warehouse.name}</p>
      {d.prescription.notes ? <p className="mb-3 rounded-md bg-canvas px-3 py-2 text-sm">Doctor's note: {d.prescription.notes}</p> : null}
      {open && assist ? (
        <p className={`mb-3 rounded-md px-3 py-2 text-sm ${assist.allergies.length ? 'bg-critical/10 text-critical' : 'bg-canvas text-muted'}`}>
          {assist.allergies.length ? <>Allergies: <b>{assist.allergies.map((a) => a.allergen + (a.reaction ? ` (${a.reaction})` : '')).join(', ')}</b></> : 'No allergies recorded. Ask the patient before handing over.'}
          {assist.doctorOverrideReason ? <span className="block text-ink">Doctor prescribed despite an allergy: {assist.doctorOverrideReason}</span> : null}
        </p>
      ) : null}
      <ErrorBox error={act.error} />
      {open && walk.length ? <p className="mb-3 rounded-md bg-primary-subtle px-3 py-2 text-sm text-ink">Collect from: <b>{walk.join(' → ')}</b></p> : null}
      <table className="data mb-3"><thead><tr><th>Prescribed</th><th>Tray</th><th>Give from stock</th><th className="w-24">Qty</th><th>Batches (FEFO)</th></tr></thead>
        <tbody>{d.items.map((i) => {
          const p = plan[i.id] ?? { medicineId: '', quantity: '', note: '' };
          const opts = sugg[i.id] ?? [];
          const med = chosen(i.id);
          const help = assist?.items[i.id];
          const need = Number(p.quantity || 0);
          const swaps = med && med.available < Math.max(need, 1) ? opts.filter((o) => med.equivalentIds.includes(o.id) && o.available >= Math.max(need, 1)) : [];
          const hits = conflict(i.id);
          return (
            <tr key={i.id} className="align-top">
              <td><b>{i.prescribed.name}</b> {i.prescribed.strength}<span className="block text-xs text-muted">{[i.prescribed.dose, i.prescribed.frequency, i.prescribed.durationDays ? `${i.prescribed.durationDays} days` : null].filter(Boolean).join(' · ')}</span><span className="text-xs text-muted">Asked: {i.quantityRequested ?? '—'}</span> <span className={`badge ${LINE_STYLE[i.status]}`}>{titleCase(i.status)}</span>
                {open && help?.recent.length ? <span className="mt-1 block text-xs text-warning">Already collected: {help.recent.map((r) => `${r.quantity} × ${r.name} on ${fmtDateTime(r.at)}`).join('; ')}</span> : null}
              </td>
              <td className="min-w-24">
                {med?.tray ? <span className="block text-base font-semibold text-navy">{med.tray}</span> : <span className="block text-sm text-muted">{med ? 'Not set' : '—'}</span>}
                {med && canSetTray(hospital.permissions) ? <button type="button" className="text-xs text-primary hover:underline" onClick={() => setTrayFor(med)}>{med.tray ? 'Change' : 'Set tray'}</button> : null}
              </td>
              <td>{editable ? (
                <select className="field-input" aria-label={`Medicine for ${i.prescribed.name}`} value={p.medicineId} onChange={(e) => setPlan({ ...plan, [i.id]: { ...p, medicineId: e.target.value, allergyChecked: false } })}>
                  <option value="">— not from stock —</option>
                  {opts.map((o) => <option key={o.id} value={o.id}>{o.label} · {o.available} free{o.strengthMatches ? '' : ' · strength differs'}</option>)}
                  {i.medicine && !opts.some((o) => o.id === i.medicine!.id) ? <option value={i.medicine.id}>{i.medicine.label}</option> : null}
                </select>) : <span className="text-sm">{i.medicine?.label ?? '—'}</span>}
                {editable && med && med.available < Math.max(need, 1) ? (
                  <span className="mt-1 block text-xs text-warning">
                    {med.available > 0 ? `Only ${med.available} in stock.` : 'Out of stock.'}{' '}
                    {swaps.length ? swaps.map((o) => <button key={o.id} type="button" className="mr-2 text-primary underline" onClick={() => setPlan({ ...plan, [i.id]: { ...p, medicineId: o.id, allergyChecked: false } })}>Use {o.label} ({o.available} free)</button>) : 'No other brand of the same medicine and strength has enough.'}
                  </span>
                ) : null}
                {editable && need > 0 && hits.length ? (
                  <label className="mt-1 flex items-start gap-2 rounded bg-critical/10 px-2 py-1.5 text-xs text-critical">
                    <input type="checkbox" className="mt-0.5" checked={p.allergyChecked ?? false} onChange={(e) => setPlan({ ...plan, [i.id]: { ...p, allergyChecked: e.target.checked } })} />
                    <span>Patient is allergic to <b>{hits.join(', ')}</b>. I have checked with the doctor.</span>
                  </label>
                ) : null}
                {editable ? <input className="field-input mt-1" placeholder="Note (e.g. buy outside)" value={p.note} onChange={(e) => setPlan({ ...plan, [i.id]: { ...p, note: e.target.value } })} /> : i.note ? <span className="block text-xs text-muted">{i.note}</span> : null}
              </td>
              <td>{editable ? <input className="field-input" type="number" min={0} step={1} aria-label={`Quantity of ${i.prescribed.name}`} value={p.quantity} onChange={(e) => setPlan({ ...plan, [i.id]: { ...p, quantity: e.target.value } })} /> : null}{editable && help?.courseQuantity && help.courseQuantity !== need ? <button type="button" className="mt-1 text-left text-xs text-primary hover:underline" onClick={() => setPlan({ ...plan, [i.id]: { ...p, quantity: String(help.courseQuantity) } })}>Full course: {help.courseQuantity}</button> : null}{editable ? null : <span className="text-sm">{i.status === 'DISPENSED' ? i.quantityDispensed : i.quantityReserved}</span>}</td>
              <td className="text-xs">{i.batches.length ? i.batches.map((b) => <span key={b.batchId} className="block"><span className="font-mono">{b.batchNumber}</span> × {b.quantity} · exp {b.expiryDate}</span>) : <span className="text-muted">—</span>}{i.amount ? <span className="mt-1 block font-medium">{rs(i.amount)}</span> : null}</td>
            </tr>
          );
        })}</tbody></table>
      {d.status === 'READY' && can('pharmacy.dispense') ? (
        <div className="mb-3 space-y-1 rounded-md bg-canvas px-3 py-2 text-sm">
          <p className="font-medium text-navy">Before handing over</p>
          <label className="flex items-center gap-2"><input type="checkbox" checked={identityChecked} onChange={(e) => setIdentityChecked(e.target.checked)} />Name and patient ID or token checked with the patient</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={counselled} onChange={(e) => setCounselled(e.target.checked)} />Explained how and when to take each medicine</label>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">Medicines total (before tax): <b>{rs(total)}</b>{d.status === 'DISPENSED' ? <span className="text-muted"> · handed over {fmtDateTime(d.dispensedAt)} by {d.dispensedBy}</span> : null}{d.cancelReason ? <span className="text-muted"> · cancelled: {d.cancelReason}</span> : null}</p>
        <div className="flex gap-2">
          {(d.status === 'QUEUED' || d.status === 'READY') && can('pharmacy.token.manage') ? <button className="btn-ghost" disabled={act.busy} onClick={cancel}>Cancel token</button> : null}
          {d.items.some((i) => i.batches.length) ? <button className="btn-ghost" onClick={() => setLabels(true)}>Print labels</button> : null}
          {editable && undecided ? <span className="self-center text-xs text-muted">Enter a quantity for every medicine, or 0 to skip it</span> : null}
          {editable ? <button className="btn-secondary" disabled={act.busy || undecided > 0 || uncheckedAllergy} onClick={() => void prepare()}>{d.status === 'READY' ? 'Re-prepare' : 'Reserve & mark ready'}</button> : null}
          {d.status === 'READY' && can('pharmacy.dispense') ? <button className="btn-primary" disabled={act.busy || !identityChecked || !counselled} onClick={() => void dispense()}>Hand over</button> : null}
        </div>
      </div>
      {labels ? <LabelModal d={d} hospitalName={hospital.name} onClose={() => setLabels(false)} /> : null}
      {trayFor ? <TrayModal base={base} medicine={trayFor} stores={[{ ...d.warehouse, tray: trayFor.tray }]} onClose={(changed) => { setTrayFor(null); if (changed) reloadTrays(); }} /> : null}
    </Modal>
  );
}
