import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rs, type Medicine, type StockBatch, type StockRow, type Transfer, type Warehouse } from '../../lib/pharmacy';
import { addDay, Empty, ErrorBox, Field, fieldErrors, fmtDateTime, localDay, Modal, PageHeader, Select, Tabs, titleCase, useAction } from '../../components/ui';
import { canSetTray, TrayModal } from './Tray';
import type { Hospital } from '../Workspace';

type Tab = 'stock' | 'medicines' | 'receipts' | 'transfers' | 'ledger' | 'check';
interface Supplier { id: string; name: string; gstin: string | null; phone: string | null }
interface Alerts { lowStock: number; expiringIn90Days: number; expiredBatches: number }

/** Batch stock per warehouse. Every change is a ledger row; balances are checked against it. */
export function Inventory({ hospital }: { hospital: Hospital }) {
  const [tab, setTab] = useState<Tab>('stock');
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const refreshAlerts = useCallback(() => api<Alerts>(`${base}/inventory/alerts`).then(setAlerts).catch(() => undefined), [base]);
  useEffect(() => {
    void refreshAlerts();
    api<Warehouse[]>(`${base}/warehouses`).then(setWarehouses).catch(() => undefined);
  }, [base, refreshAlerts]);
  const tabs: Array<{ id: Tab; label: string }> = [{ id: 'stock', label: 'Stock' }, { id: 'medicines', label: 'Medicines' }];
  if (can('inventory.read')) tabs.push({ id: 'receipts', label: 'Goods received' }, { id: 'transfers', label: 'Transfers' }, { id: 'ledger', label: 'Ledger' });
  if (can('inventory.manage')) tabs.push({ id: 'check', label: 'Reconciliation' });
  return (
    <div className="max-w-6xl">
      <PageHeader title="Inventory" subtitle="Batch-level stock for this hospital only. Stock cannot go below zero and expired batches cannot be issued." />
      {alerts ? (
        <div className="mb-4 grid grid-cols-3 gap-3">
          <Stat label="Below reorder level" value={alerts.lowStock} tone={alerts.lowStock ? 'text-warning' : ''} />
          <Stat label="Batches expiring in 90 days" value={alerts.expiringIn90Days} tone={alerts.expiringIn90Days ? 'text-warning' : ''} />
          <Stat label="Expired batches on hand" value={alerts.expiredBatches} tone={alerts.expiredBatches ? 'text-critical' : ''} />
        </div>
      ) : null}
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'stock' ? <Stock hospital={hospital} warehouses={warehouses.filter((w) => w.mine)} onChange={refreshAlerts} /> :
       tab === 'medicines' ? <Medicines hospital={hospital} /> :
       tab === 'receipts' ? <Receipts hospital={hospital} warehouses={warehouses.filter((w) => w.mine)} onChange={refreshAlerts} /> :
       tab === 'transfers' ? <Transfers hospital={hospital} warehouses={warehouses} /> :
       tab === 'ledger' ? <Ledger base={base} /> : <Check base={base} />}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return <div className="card p-3"><p className="text-xs text-muted">{label}</p><p className={`text-2xl font-semibold ${tone}`}>{value}</p></div>;
}

function Stock({ hospital, warehouses, onChange }: { hospital: Hospital; warehouses: Warehouse[]; onChange: () => void }) {
  const [filter, setFilter] = useState('all');
  const [warehouseId, setWarehouseId] = useState('');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<StockRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [adjust, setAdjust] = useState<{ row: StockRow; batch: StockBatch } | null>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<StockRow[]>(`${base}/inventory/stock?filter=${filter}${warehouseId ? `&warehouseId=${warehouseId}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => { setRows(r); setError(null); }).catch(setError), [base, filter, warehouseId, q]);
  useEffect(() => { void load(); }, [load]);
  const canAdjust = hospital.permissions.includes('inventory.manage');
  const canTray = canSetTray(hospital.permissions);
  const [tray, setTray] = useState<StockRow | null>(null);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="field-input w-56" placeholder="Search medicine" aria-label="Search medicine" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="field-input w-48" aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All medicines</option><option value="low">Below reorder level</option><option value="expiring">Expiring in 90 days</option><option value="expired">Expired</option>
        </select>
        <select className="field-input w-48" aria-label="Warehouse" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          <option value="">All warehouses</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No stock matches" /> : (
          <table className="data"><thead><tr><th>Medicine</th><th>Tray</th><th>On hand</th><th>Free</th><th>Batches</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.medicine.id}>
                <td><b>{r.medicine.label}</b>{r.low ? <span className="badge ml-1 bg-warning/10 text-warning">Low</span> : null}<span className="block text-xs text-muted">{r.medicine.code} · {r.medicine.genericName} · reorder at {r.medicine.reorderLevel}</span></td>
                <td className="text-sm">
                  {r.trays.map((t) => <span key={t.warehouseId} className="block font-semibold text-navy">{t.location}{warehouses.length > 1 ? <span className="block text-xs font-normal text-muted">{warehouses.find((w) => w.id === t.warehouseId)?.name}</span> : null}</span>)}
                  {canTray ? <button className="text-xs text-primary hover:underline" onClick={() => setTray(r)}>{r.trays.length ? 'Change' : 'Set tray'}</button> : r.trays.length ? null : <span className="text-muted">—</span>}
                </td>
                <td>{r.onHand}{r.expired ? <span className="block text-xs text-critical">{r.expired} expired</span> : null}</td>
                <td className="font-medium">{r.available}</td>
                <td className="text-xs">{r.batches.length === 0 ? <span className="text-muted">None</span> : r.batches.map((b) => (
                  <div key={`${b.warehouse.id}-${b.batchId}`} className="flex items-center justify-between gap-2 py-0.5">
                    <span><span className="font-mono">{b.batchNumber}</span> · exp <span className={b.expired ? 'text-critical' : b.expiringSoon ? 'text-warning' : ''}>{b.expiryDate}</span> · {b.quantity}{b.reserved ? ` (${b.reserved} held)` : ''} · {b.warehouse.name}</span>
                    {canAdjust ? <button className="text-primary hover:underline" onClick={() => setAdjust({ row: r, batch: b })}>Adjust</button> : null}
                  </div>
                ))}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {tray ? <TrayModal base={base} medicine={tray.medicine} stores={warehouses.map((w) => ({ id: w.id, name: w.name, tray: tray.trays.find((t) => t.warehouseId === w.id)?.location ?? null }))} onClose={(changed) => { setTray(null); if (changed) void load(); }} /> : null}
      {adjust ? <AdjustModal base={base} {...adjust} onClose={(changed) => { setAdjust(null); if (changed) { void load(); onChange(); } }} /> : null}
    </>
  );
}

function AdjustModal({ base, row, batch, onClose }: { base: string; row: StockRow; batch: StockBatch; onClose: (changed: boolean) => void }) {
  const [f, setF] = useState({ direction: 'out', quantity: '', kind: batch.expired ? 'EXPIRED' : 'COUNT', reason: '' });
  const act = useAction();
  const errs = fieldErrors(act.error);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const n = Number(f.quantity);
      await api(`${base}/inventory/adjustments`, { body: { warehouseId: batch.warehouse.id, batchId: batch.batchId, quantity: f.direction === 'out' ? -n : n, kind: f.kind, reason: f.reason } });
      onClose(true);
    });
  };
  return (
    <Modal title={`Adjust ${row.medicine.label} · ${batch.batchNumber}`} onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm text-muted">{batch.warehouse.name}: {batch.quantity} on hand, {batch.reserved} held for prescriptions. Held stock cannot be removed.</p>
        <ErrorBox error={act.error} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Change" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="out">Remove stock</option><option value="in">Add stock</option></Select>
          <Field label="Quantity" type="number" min={1} step={1} required value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} error={errs.quantity} />
        </div>
        <Select label="Reason type" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="COUNT">Physical count correction</option><option value="DAMAGED">Damaged (write-off)</option><option value="EXPIRED">Expired (write-off)</option><option value="RETURN">Returned by patient</option><option value="OTHER">Other</option>
        </Select>
        <Field label="Reason" required minLength={5} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} error={errs.reason} hint="Recorded in the ledger and audit log." />
        <div className="flex justify-end"><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Record adjustment'}</button></div>
      </form>
    </Modal>
  );
}

function Medicines({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<Medicine[] | null>(null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Medicine | 'new' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Medicine[]>(`${base}/medicines?includeInactive=true${q ? `&q=${encodeURIComponent(q)}` : ''}`).then(setRows).catch(setError), [base, q]);
  useEffect(() => { void load(); }, [load]);
  const canEdit = hospital.permissions.includes('inventory.manage');
  return (
    <>
      <div className="mb-3 flex justify-between gap-2">
        <input className="field-input w-64" placeholder="Search generic or brand" aria-label="Search medicines" value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit ? <button className="btn-primary" onClick={() => setEdit('new')}>Add medicine</button> : null}
      </div>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No medicines yet" body={canEdit ? 'Add the medicines this pharmacy stocks.' : undefined} /> : (
          <table className="data"><thead><tr><th>Medicine</th><th>Price</th><th>Tax</th><th>Stock</th><th /></tr></thead>
            <tbody>{rows.map((m) => (
              <tr key={m.id} className={m.isActive ? '' : 'opacity-60'}>
                <td><b>{m.label}</b>{m.isActive ? null : <span className="badge ml-1 bg-canvas text-muted">Inactive</span>}<span className="block text-xs text-muted">{m.code} · {m.genericName}{m.manufacturer ? ` · ${m.manufacturer}` : ''}</span></td>
                <td>{rs(m.sellingPrice)} <span className="text-xs text-muted">/ {m.unit}</span></td>
                <td>{m.taxRatePercent}%</td>
                <td className="text-sm">{m.stock ? <>{m.stock.available} free{m.stock.nextExpiry ? <span className="block text-xs text-muted">next expiry {m.stock.nextExpiry}</span> : null}</> : '—'}</td>
                <td className="text-right">{canEdit ? <button className="btn-ghost h-8 px-3 text-xs" onClick={() => setEdit(m)}>Edit</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {edit ? <MedicineModal base={base} medicine={edit === 'new' ? null : edit} onClose={(changed) => { setEdit(null); if (changed) void load(); }} /> : null}
    </>
  );
}

function MedicineModal({ base, medicine, onClose }: { base: string; medicine: Medicine | null; onClose: (changed: boolean) => void }) {
  const m = medicine;
  const [f, setF] = useState({ code: m?.code ?? '', genericName: m?.genericName ?? '', brandName: m?.brandName ?? '', strength: m?.strength ?? '', form: m?.form ?? 'Tablet', unit: m?.unit ?? 'tablet', manufacturer: m?.manufacturer ?? '', hsnCode: m?.hsnCode ?? '', sellingPrice: String(m?.sellingPrice ?? ''), taxRatePercent: String(m?.taxRatePercent ?? '12'), reorderLevel: String(m?.reorderLevel ?? '0'), isActive: m?.isActive ?? true });
  const act = useAction();
  const errs = fieldErrors(act.error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const body = { genericName: f.genericName, brandName: f.brandName || null, strength: f.strength || null, form: f.form, unit: f.unit, manufacturer: f.manufacturer || null, hsnCode: f.hsnCode || null, sellingPrice: Number(f.sellingPrice), taxRatePercent: Number(f.taxRatePercent), reorderLevel: Number(f.reorderLevel) };
    void act.run(async () => {
      if (m) await api(`${base}/medicines/${m.id}`, { method: 'PATCH', body: { ...body, isActive: f.isActive } });
      else await api(`${base}/medicines`, { body: { ...body, code: f.code.toUpperCase(), brandName: f.brandName || undefined, strength: f.strength || undefined, manufacturer: f.manufacturer || undefined, hsnCode: f.hsnCode || undefined } });
      onClose(true);
    });
  };
  return (
    <Modal title={m ? `Edit ${m.label}` : 'Add medicine'} onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBox error={act.error} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Code" required disabled={Boolean(m)} value={f.code} onChange={set('code')} error={errs.code} hint="Same code in every hospital, so transfers can match." />
          <Field label="Generic name" required value={f.genericName} onChange={set('genericName')} error={errs.genericName} />
          <Field label="Brand name" value={f.brandName} onChange={set('brandName')} />
          <Field label="Strength" placeholder="500 mg" value={f.strength} onChange={set('strength')} />
          <Field label="Form" required value={f.form} onChange={set('form')} />
          <Field label="Unit sold" required value={f.unit} onChange={set('unit')} />
          <Field label="Selling price (₹ per unit)" type="number" min={0} step="0.01" required value={f.sellingPrice} onChange={set('sellingPrice')} error={errs.sellingPrice} />
          <Field label="GST %" type="number" min={0} max={100} step="0.01" value={f.taxRatePercent} onChange={set('taxRatePercent')} error={errs.taxRatePercent} />
          <Field label="Reorder level" type="number" min={0} step={1} value={f.reorderLevel} onChange={set('reorderLevel')} />
          <Field label="HSN code" value={f.hsnCode} onChange={set('hsnCode')} />
          <Field label="Manufacturer" value={f.manufacturer} onChange={set('manufacturer')} />
        </div>
        {m ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active (can be received and dispensed)</label> : null}
        <div className="flex justify-end"><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

interface ReceiptRow { id: string; grnNumber: string; supplier: string; warehouse: string; supplierInvoiceRef: string | null; createdAt: string; lines: number; totalCost: number }
interface Line { medicineId: string; batchNumber: string; expiryDate: string; quantity: string; purchasePrice: string; sellingPrice: string }
const blankLine = (): Line => ({ medicineId: '', batchNumber: '', expiryDate: '', quantity: '', purchasePrice: '', sellingPrice: '' });

function Receipts({ hospital, warehouses, onChange }: { hospital: Hospital; warehouses: Warehouse[]; onChange: () => void }) {
  const [rows, setRows] = useState<ReceiptRow[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<ReceiptRow[]>(`${base}/inventory/receipts`).then(setRows).catch(setError), [base]);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      {hospital.permissions.includes('inventory.manage') ? <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => setOpen(true)}>Receive goods</button></div> : null}
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No goods received yet" /> : (
          <table className="data"><thead><tr><th>GRN</th><th>Supplier</th><th>Lines</th><th>Cost</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><span className="font-mono">{r.grnNumber}</span><span className="block text-xs text-muted">{fmtDateTime(r.createdAt)}</span></td>
                <td>{r.supplier}<span className="block text-xs text-muted">{r.supplierInvoiceRef ? `Invoice ${r.supplierInvoiceRef} · ` : ''}{r.warehouse}</span></td>
                <td>{r.lines}</td>
                <td>{rs(r.totalCost)}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {open ? <ReceiveModal base={base} warehouses={warehouses} onClose={(changed) => { setOpen(false); if (changed) { void load(); onChange(); } }} /> : null}
    </>
  );
}

function ReceiveModal({ base, warehouses, onClose }: { base: string; warehouses: Warehouse[]; onClose: (changed: boolean) => void }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [meds, setMeds] = useState<Medicine[]>([]);
  const [head, setHead] = useState({ warehouseId: warehouses[0]?.id ?? '', supplierId: '', supplierInvoiceRef: '', newSupplier: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const act = useAction();
  useEffect(() => {
    api<Supplier[]>(`${base}/suppliers`).then((s) => { setSuppliers(s); setHead((h) => ({ ...h, supplierId: h.supplierId || s[0]?.id || '' })); }).catch(() => undefined);
    api<Medicine[]>(`${base}/medicines`).then(setMeds).catch(() => undefined);
  }, [base]);
  const setLine = (i: number, k: keyof Line, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const addSupplier = () => act.run(async () => {
    const s = await api<Supplier>(`${base}/suppliers`, { body: { name: head.newSupplier.trim() } });
    setSuppliers([...suppliers, s]);
    setHead({ ...head, supplierId: s.id, newSupplier: '' });
  });
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await api(`${base}/inventory/receipts`, { body: { warehouseId: head.warehouseId, supplierId: head.supplierId, supplierInvoiceRef: head.supplierInvoiceRef || undefined, items: lines.map((l) => ({ medicineId: l.medicineId, batchNumber: l.batchNumber, expiryDate: l.expiryDate, quantity: Number(l.quantity), purchasePrice: Number(l.purchasePrice), sellingPrice: l.sellingPrice ? Number(l.sellingPrice) : undefined })) } });
      onClose(true);
    });
  };
  return (
    <Modal wide title="Receive goods" onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBox error={act.error} />
        <div className="grid grid-cols-3 gap-3">
          <Select label="Into warehouse" value={head.warehouseId} onChange={(e) => setHead({ ...head, warehouseId: e.target.value })}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
          <Select label="Supplier" value={head.supplierId} onChange={(e) => setHead({ ...head, supplierId: e.target.value })}><option value="">Choose…</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          <Field label="Supplier invoice no." value={head.supplierInvoiceRef} onChange={(e) => setHead({ ...head, supplierInvoiceRef: e.target.value })} />
        </div>
        <div className="flex items-end gap-2">
          <Field label="New supplier" value={head.newSupplier} onChange={(e) => setHead({ ...head, newSupplier: e.target.value })} />
          <button type="button" className="btn-secondary" disabled={act.busy || head.newSupplier.trim().length < 2} onClick={() => void addSupplier()}>Add supplier</button>
        </div>
        <table className="data"><thead><tr><th>Medicine</th><th>Batch</th><th>Expiry</th><th>Qty</th><th>Cost ₹</th><th>MRP ₹ (optional)</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td><select className="field-input" aria-label="Medicine" required value={l.medicineId} onChange={(e) => setLine(i, 'medicineId', e.target.value)}><option value="">Choose…</option>{meds.map((m) => <option key={m.id} value={m.id}>{m.label} ({m.code})</option>)}</select></td>
              <td><input className="field-input" aria-label="Batch number" required value={l.batchNumber} onChange={(e) => setLine(i, 'batchNumber', e.target.value)} /></td>
              <td><input className="field-input" aria-label="Expiry date" type="date" required min={addDay(localDay(), 1)} value={l.expiryDate} onChange={(e) => setLine(i, 'expiryDate', e.target.value)} /></td>
              <td><input className="field-input w-20" aria-label="Quantity" type="number" min={1} step={1} required value={l.quantity} onChange={(e) => setLine(i, 'quantity', e.target.value)} /></td>
              <td><input className="field-input w-24" aria-label="Purchase price" type="number" min={0} step="0.01" required value={l.purchasePrice} onChange={(e) => setLine(i, 'purchasePrice', e.target.value)} /></td>
              <td><input className="field-input w-24" aria-label="Selling price" type="number" min={0} step="0.01" value={l.sellingPrice} onChange={(e) => setLine(i, 'sellingPrice', e.target.value)} /></td>
              <td>{lines.length > 1 ? <button type="button" className="text-xs text-critical" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button> : null}</td>
            </tr>
          ))}</tbody></table>
        <div className="flex justify-between">
          <button type="button" className="btn-ghost" onClick={() => setLines([...lines, blankLine()])}>Add line</button>
          <button className="btn-primary" disabled={act.busy || !head.supplierId}>{act.busy ? 'Saving…' : 'Record receipt'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Transfers({ hospital, warehouses }: { hospital: Hospital; warehouses: Warehouse[] }) {
  const [rows, setRows] = useState<Transfer[] | null>(null);
  const [open, setOpen] = useState(false);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const load = useCallback(() => api<Transfer[]>(`${base}/stock-transfers`).then(setRows).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);
  const step = (t: Transfer, action: string, body: unknown = {}) => act.run(async () => { await api(`${base}/stock-transfers/${t.id}/${action}`, { body }); await load(); });
  const cancel = (t: Transfer) => {
    const reason = window.prompt('Why is this transfer cancelled? (at least 5 characters)');
    if (reason && reason.trim().length >= 5) void step(t, 'cancel', { reason: reason.trim() });
  };
  return (
    <>
      {can('inventory.manage') ? <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => setOpen(true)}>Request transfer</button></div> : null}
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No transfers" /> : (
          <table className="data"><thead><tr><th>Transfer</th><th>From → to</th><th>Items</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.id}>
                <td><span className="font-mono">{t.transferNumber}</span><span className="block text-xs text-muted">{fmtDateTime(t.requestedAt)} · {t.requestedBy}</span>{t.reason ? <span className="block text-xs text-muted">{t.reason}</span> : null}</td>
                <td className="text-sm">{t.from.hospital.name} · {t.from.warehouse.name}<span className="block">→ {t.to.hospital.name} · {t.to.warehouse.name}</span></td>
                <td className="text-xs">{t.items.map((i) => <span key={i.id} className="block">{i.medicine} · <span className="font-mono">{i.batchNumber}</span> × {i.quantity}</span>)}</td>
                <td><span className="badge bg-canvas text-ink">{titleCase(t.status)}</span>{t.approvedBy ? <span className="block text-xs text-muted">approved by {t.approvedBy}</span> : null}{t.cancelReason ? <span className="block text-xs text-muted">{t.cancelReason}</span> : null}</td>
                <td className="space-x-1 whitespace-nowrap text-right">
                  {t.status === 'REQUESTED' && t.direction !== 'in' && can('inventory.transfer.approve') ? <button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void step(t, 'approve')}>Approve</button> : null}
                  {t.status === 'APPROVED' && t.direction !== 'in' && can('inventory.manage') ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void step(t, 'dispatch')}>Dispatch</button> : null}
                  {t.status === 'DISPATCHED' && t.direction !== 'out' && can('inventory.manage') ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void step(t, 'receive')}>Receive</button> : null}
                  {(t.status === 'REQUESTED' || t.status === 'APPROVED') && t.direction !== 'in' && can('inventory.manage') ? <button className="btn-ghost h-8 px-3 text-xs" disabled={act.busy} onClick={() => cancel(t)}>Cancel</button> : null}
                </td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">The requester cannot approve their own transfer. Stock leaves on dispatch and arrives only when the receiving warehouse confirms.</p>
      {open ? <TransferModal base={base} warehouses={warehouses} onClose={(changed) => { setOpen(false); if (changed) void load(); }} /> : null}
    </>
  );
}

function TransferModal({ base, warehouses, onClose }: { base: string; warehouses: Warehouse[]; onClose: (changed: boolean) => void }) {
  const mine = warehouses.filter((w) => w.mine);
  const [from, setFrom] = useState(mine[0]?.id ?? '');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [stock, setStock] = useState<StockRow[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const act = useAction();
  useEffect(() => { if (from) api<StockRow[]>(`${base}/inventory/stock?warehouseId=${from}`).then(setStock).catch(() => undefined); setQty({}); }, [base, from]);
  const batches = stock.flatMap((r) => r.batches.filter((b) => !b.expired && b.quantity - b.reserved > 0).map((b) => ({ ...b, label: r.medicine.label })));
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const items = Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([batchId, v]) => ({ batchId, quantity: Number(v) }));
    void act.run(async () => { await api(`${base}/stock-transfers`, { body: { fromWarehouseId: from, toWarehouseId: to, reason: reason || undefined, items } }); onClose(true); });
  };
  return (
    <Modal wide title="Request stock transfer" onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBox error={act.error} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="From (this hospital)" value={from} onChange={(e) => setFrom(e.target.value)}>{mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
          <Select label="To" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose…</option>{warehouses.filter((w) => w.id !== from).map((w) => <option key={w.id} value={w.id}>{w.hospital.name} · {w.name}</option>)}</Select>
        </div>
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="max-h-72 overflow-y-auto rounded-md border border-line">
          <table className="data"><thead><tr><th>Medicine</th><th>Batch</th><th>Free</th><th className="w-28">Send</th></tr></thead>
            <tbody>{batches.length === 0 ? <tr><td colSpan={4} className="text-muted">No free, unexpired stock in this warehouse.</td></tr> : batches.map((b) => (
              <tr key={b.batchId}><td>{b.label}</td><td className="font-mono text-xs">{b.batchNumber} · exp {b.expiryDate}</td><td>{b.quantity - b.reserved}</td>
                <td><input className="field-input" type="number" min={0} max={b.quantity - b.reserved} step={1} aria-label={`Send ${b.label} ${b.batchNumber}`} value={qty[b.batchId] ?? ''} onChange={(e) => setQty({ ...qty, [b.batchId]: e.target.value })} /></td></tr>
            ))}</tbody></table>
        </div>
        <div className="flex justify-end"><button className="btn-primary" disabled={act.busy || !to || !Object.values(qty).some((v) => Number(v) > 0)}>{act.busy ? 'Saving…' : 'Request transfer'}</button></div>
      </form>
    </Modal>
  );
}

interface LedgerRow { id: string; at: string; type: string; quantity: number; balanceAfter: number; medicine: string; batchNumber: string; warehouse: string; referenceType: string | null; reason: string | null; by: string | null }
function Ledger({ base }: { base: string }) {
  const [rows, setRows] = useState<LedgerRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<LedgerRow[]>(`${base}/inventory/ledger`).then(setRows).catch(setError); }, [base]);
  return (
    <>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No stock movements yet" /> : (
          <table className="data"><thead><tr><th>When</th><th>Movement</th><th>Medicine · batch</th><th className="text-right">Qty</th><th className="text-right">Balance</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td className="text-xs">{fmtDateTime(r.at)}<span className="block text-muted">{r.by ?? 'System'}</span></td>
                <td className="text-sm">{titleCase(r.type)}{r.reason ? <span className="block text-xs text-muted">{r.reason}</span> : null}</td>
                <td className="text-sm">{r.medicine}<span className="block text-xs text-muted"><span className="font-mono">{r.batchNumber}</span> · {r.warehouse}</span></td>
                <td className={`text-right font-mono ${r.quantity < 0 ? 'text-critical' : 'text-success'}`}>{r.quantity > 0 ? '+' : ''}{r.quantity}</td>
                <td className="text-right font-mono">{r.balanceAfter}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
    </>
  );
}

function Check({ base }: { base: string }) {
  const [r, setR] = useState<{ checkedBalances: number; ok: boolean; mismatches: Array<{ warehouseId: string; batchId: string; balance: number; ledger: number }> } | null>(null);
  const act = useAction();
  const run = () => act.run(async () => setR(await api(`${base}/inventory/reconciliation`)));
  useEffect(() => { void run(); }, [base]);
  return (
    <div className="card p-4">
      <ErrorBox error={act.error} />
      {r ? (r.ok ? <p className="text-sm text-success">All {r.checkedBalances} stock balances match the ledger.</p> : (
        <div><p className="mb-2 text-sm text-critical">{r.mismatches.length} balance(s) disagree with the ledger. Investigate before adjusting.</p>
          <ul className="text-xs">{r.mismatches.map((m) => <li key={`${m.warehouseId}-${m.batchId}`} className="font-mono">batch {m.batchId}: balance {m.balance}, ledger {m.ledger}</li>)}</ul></div>
      )) : <div className="h-12 animate-pulse" />}
      <button className="btn-secondary mt-3" disabled={act.busy} onClick={() => void run()}>Check again</button>
    </div>
  );
}
