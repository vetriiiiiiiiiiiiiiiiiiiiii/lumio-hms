import { useCallback, useEffect, useState } from 'react';
import { Empty, ErrorBox, Field, fieldErrors, Modal, PageHeader, useAction } from '../../components/ui';
import { api } from '../../lib/api';
import { useLiveRefresh } from '../../lib/live';
import { rs } from '../../lib/pharmacy';
import type { Hospital } from '../Workspace';

type Stage = 'EXPIRED' | 'DAYS_30' | 'DAYS_90' | 'LATER';
interface Total { batches: number; costValue: number }
interface Item { batchId: string; batchNumber: string; medicine: { id: string; code: string; label: string; unit: string }; warehouse: { id: string; name: string }; tray: string | null; supplier: string | null; expiryDate: string; daysLeft: number; stage: Stage; quantity: number; reserved: number; costValue: number }
export interface ExpiryList { today: string; expired: Total; within30Days: Total; within90Days: Total; items: Item[] }

const TONE: Record<Stage, string> = { EXPIRED: 'bg-critical/10 text-critical', DAYS_30: 'bg-warning/10 text-warning', DAYS_90: 'bg-canvas text-muted', LATER: 'bg-canvas text-muted' };
const left = (n: number) => (n < 0 ? `Expired ${-n} ${n === -1 ? 'day' : 'days'} ago` : n === 0 ? 'Last day today' : `${n} ${n === 1 ? 'day' : 'days'} left`);
const batches = (n: number) => `${n} ${n === 1 ? 'batch' : 'batches'}`;

/** Totals for the sidebar badge and the notice; null until loaded or without stock access. */
export function useExpirySummary(hospital: Hospital | null): { data: ExpiryList | null; reload: () => void } {
  const id = hospital && hospital.status === 'ACTIVE' && hospital.permissions.includes('inventory.read') ? hospital.hospitalId : null;
  const [data, setData] = useState<ExpiryList | null>(null);
  const load = useCallback(() => {
    if (id) api<ExpiryList>(`/hospitals/${id}/inventory/expiry`).then(setData).catch(() => undefined);
  }, [id]);
  useEffect(() => {
    setData(null);
    load();
    const t = setInterval(load, 15 * 60_000);
    return () => clearInterval(t);
  }, [load]);
  useLiveRefresh(['inventory', 'pharmacy'], load);
  return { data: id ? data : null, reload: load };
}

/** Shown above the pharmacy counter, inventory and the hospital dashboard while something needs action. */
export function ExpiryNotice({ data, onOpen }: { data: ExpiryList | null; onOpen: () => void }) {
  if (!data || (!data.expired.batches && !data.within30Days.batches)) return null;
  const expired = data.expired.batches;
  return (
    <div role="status" className={`mb-4 flex max-w-6xl items-center justify-between gap-4 rounded-md border px-4 py-2 text-sm text-ink ${expired ? 'border-critical/30 bg-critical/5' : 'border-warning/40 bg-warning/10'}`}>
      <span>
        {expired ? <><b>{batches(expired)} expired</b> and still in stock. </> : null}
        {data.within30Days.batches ? <>{batches(data.within30Days.batches)} {data.within30Days.batches === 1 ? 'expires' : 'expire'} within 30 days.</> : null}
      </span>
      <button className="btn-secondary shrink-0" onClick={onOpen}>View expiry list</button>
    </div>
  );
}

/** Batches on hand by expiry date. Stores staff remove expired stock here; everyone else can see it. */
export function Expiry({ hospital, onChanged }: { hospital: Hospital; onChanged: () => void }) {
  const [days, setDays] = useState(90);
  const [data, setData] = useState<ExpiryList | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [remove, setRemove] = useState<Item | null>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<ExpiryList>(`${base}/inventory/expiry?days=${days}`).then((r) => { setData(r); setError(null); }).catch(setError), [base, days]);
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(['inventory', 'pharmacy'], load);
  const canRemove = hospital.permissions.includes('inventory.manage');
  return (
    <div className="max-w-6xl">
      <PageHeader title="Medicine expiry" subtitle="Expired stock cannot be handed to patients. Pharmacy, stores and hospital admin are emailed at 90 days, 30 days and on expiry." />
      <ErrorBox error={error} />
      {!data ? <div className="card h-48 animate-pulse" /> : (
        <>
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Tile label="Expired, still in stock" t={data.expired} tone={data.expired.batches ? 'text-critical' : 'text-navy'} />
            <Tile label="Expires within 30 days" t={data.within30Days} tone={data.within30Days.batches ? 'text-warning' : 'text-navy'} />
            <Tile label="Expires in 31 to 90 days" t={data.within90Days} tone="text-navy" />
          </div>
          <div className="mb-3">
            <select className="field-input w-56" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={30}>Next 30 days</option><option value={90}>Next 90 days</option><option value={180}>Next 6 months</option><option value={365}>Next 12 months</option>
            </select>
          </div>
          <div className="card overflow-hidden">
            {data.items.length === 0 ? <Empty title="Nothing expires in this period" /> : (
              <table className="data">
                <thead><tr><th>Medicine</th><th>Batch</th><th>Expiry date</th><th>In stock</th><th className="text-right">Cost</th>{canRemove ? <th /> : null}</tr></thead>
                <tbody>{data.items.map((i) => (
                  <tr key={`${i.warehouse.id}-${i.batchId}`}>
                    <td><b>{i.medicine.label}</b><span className="block text-xs text-muted">{i.medicine.code}{i.supplier ? ` · ${i.supplier}` : ''}</span></td>
                    <td><span className="font-mono text-xs">{i.batchNumber}</span><span className="block text-xs text-muted">{i.warehouse.name}{i.tray ? <> · <b className="text-ink">{i.tray}</b></> : null}</span></td>
                    <td className="whitespace-nowrap">{i.expiryDate}<span className={`badge ml-2 ${TONE[i.stage]}`}>{left(i.daysLeft)}</span></td>
                    <td className="whitespace-nowrap">{i.quantity} {i.medicine.unit}{i.reserved ? <span className="block text-xs text-muted">{i.reserved} held for prescriptions</span> : null}</td>
                    <td className="text-right">{rs(i.costValue)}</td>
                    {canRemove ? <td className="text-right">{i.stage === 'EXPIRED' && i.quantity > i.reserved ? <button className="btn-secondary h-8 whitespace-nowrap px-3 text-xs" onClick={() => setRemove(i)}>Remove from stock</button> : null}</td> : null}
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </>
      )}
      {remove ? <RemoveModal base={base} item={remove} onClose={(changed) => { setRemove(null); if (changed) { void load(); onChanged(); } }} /> : null}
    </div>
  );
}

function Tile({ label, t, tone }: { label: string; t: Total; tone: string }) {
  return <div className="card p-3"><p className="text-xs text-muted">{label}</p><p className={`text-2xl font-semibold ${tone}`}>{t.batches}</p><p className="text-xs text-muted">{rs(t.costValue)} at cost</p></div>;
}

function RemoveModal({ base, item, onClose }: { base: string; item: Item; onClose: (changed: boolean) => void }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  const free = item.quantity - item.reserved;
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await api(`${base}/inventory/adjustments`, { body: { warehouseId: item.warehouse.id, batchId: item.batchId, quantity: -free, kind: 'EXPIRED', reason } });
      onClose(true);
    });
  };
  return (
    <Modal title={`Remove expired ${item.medicine.label}`} onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm">This removes all {free} {item.medicine.unit} of batch <b>{item.batchNumber}</b> (expired {item.expiryDate}) from {item.warehouse.name}. It is recorded as a write-off.</p>
        {item.reserved ? <p className="text-sm text-muted">{item.reserved} more are held for prescriptions. The pharmacy must prepare or cancel those first.</p> : null}
        <ErrorBox error={act.error} />
        <Field label="What was done with it" required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} error={fieldErrors(act.error).reason} hint="For example: returned to supplier, or destroyed. Kept in the stock ledger." />
        <div className="flex justify-end gap-2"><button type="button" className="btn-ghost" onClick={() => onClose(false)}>Cancel</button><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Removing…' : 'Remove from stock'}</button></div>
      </form>
    </Modal>
  );
}
