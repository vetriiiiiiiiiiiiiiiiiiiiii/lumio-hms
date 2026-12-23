import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rs } from '../../lib/pharmacy';
import { ErrorBox } from '../../components/ui';

export interface FormularyItem { id: string; label: string; genericName: string; brandName: string | null; strength: string | null; form: string; unit: string; price: number; available: number; low: boolean }

/** Live pharmacy stock beside the prescription: search, see what is available, click to prescribe. */
export function Formulary({ base, onPick, onStock }: { base: string; onPick: (m: FormularyItem) => void; onStock: (rows: FormularyItem[]) => void }) {
  const [q, setQ] = useState('');
  const [inStock, setInStock] = useState(true);
  const [rows, setRows] = useState<FormularyItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    const load = () => api<FormularyItem[]>(`${base}/pharmacy/formulary?inStock=${inStock}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)
      .then((r) => { if (live) { setRows(r); onStock(r); setError(null); } })
      .catch((e) => { if (live) setError(e); });
    const first = setTimeout(load, q ? 250 : 0);
    const again = setInterval(load, 30_000);
    return () => { live = false; clearTimeout(first); clearInterval(again); };
  }, [base, q, inStock]);
  return (
    <div className="rounded-md border border-line">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-canvas px-3 py-2">
        <p className="text-sm font-semibold text-navy">Pharmacy stock</p>
        <input className="field-input h-8 max-w-xs flex-1" aria-label="Search pharmacy stock" placeholder="Search medicine or brand" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} />In stock only</label>
      </div>
      <ErrorBox error={error} />
      <ul className="max-h-52 divide-y divide-line overflow-y-auto">
        {rows === null ? <li className="h-16 animate-pulse" /> : rows.length === 0 ? <li className="px-3 py-3 text-sm text-muted">{inStock ? 'Nothing in stock matches. Untick “In stock only”, or type the medicine below to buy outside.' : 'Not in the pharmacy catalogue. Type it below; the patient can buy it outside.'}</li> : rows.map((m) => (
          <li key={m.id}>
            <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-primary-subtle" onClick={() => onPick(m)}>
              <span><b className="font-medium text-navy">{m.genericName}{m.strength ? ` ${m.strength}` : ''}</b> <span className="text-muted">{[m.brandName, m.form].filter(Boolean).join(' · ')}</span></span>
              <span className="flex shrink-0 items-center gap-3 text-xs"><span className="text-muted">{rs(m.price)}</span><StockBadge m={m} /><span className="text-primary">Add</span></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function StockBadge({ m, need = 0 }: { m: FormularyItem; need?: number }) {
  if (m.available <= 0) return <span className="badge bg-critical/10 text-critical">Out of stock</span>;
  if (need > m.available) return <span className="badge bg-warning/10 text-warning">Only {m.available} in stock</span>;
  return <span className={`badge ${m.low ? 'bg-warning/10 text-warning' : 'bg-success/10 text-success'}`}>{m.available} in stock</span>;
}
