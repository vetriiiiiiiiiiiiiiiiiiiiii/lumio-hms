import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { money, type LabPackage, type LabTest, type RadService } from '../../lib/diagnostics';
import { Empty, ErrorBox, Modal, PageHeader, Select, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

const MODALITIES = ['XRAY', 'ULTRASOUND', 'CT', 'MRI', 'MAMMOGRAPHY', 'FLUOROSCOPY', 'OTHER'];
type RangeRow = { sex: string; ageMinYears: string; ageMaxYears: string; low: string; high: string; criticalLow: string; criticalHigh: string; text: string };
type ParamRow = { code: string; name: string; unit: string; valueType: 'NUMERIC' | 'TEXT' | 'OPTION'; options: string; normalOptions: string; decimals: string; ranges: RangeRow[] };
const blankRange = (): RangeRow => ({ sex: '', ageMinYears: '', ageMaxYears: '', low: '', high: '', criticalLow: '', criticalHigh: '', text: '' });
const blankParam = (): ParamRow => ({ code: '', name: '', unit: '', valueType: 'NUMERIC', options: '', normalOptions: '', decimals: '1', ranges: [blankRange()] });
const n = (v: string) => (v.trim() === '' ? undefined : Number(v));
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

/** Hospital catalogue of lab tests, packages and imaging services. Prices are snapshotted on each order. */
export function Catalogue({ hospital, initial }: { hospital: Hospital; initial: 'lab' | 'radiology' }) {
  const p = hospital.permissions;
  const [tab, setTab] = useState<'tests' | 'packages' | 'services'>(initial === 'lab' ? 'tests' : 'services');
  const [tests, setTests] = useState<LabTest[] | null>(null);
  const [packages, setPackages] = useState<LabPackage[] | null>(null);
  const [services, setServices] = useState<RadService[] | null>(null);
  const [editTest, setEditTest] = useState<LabTest | 'new' | null>(null);
  const [newPackage, setNewPackage] = useState(false);
  const [editService, setEditService] = useState<RadService | 'new' | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => act.run(async () => {
    if (p.includes('lab.catalogue.manage')) {
      const [t, pk] = await Promise.all([api<LabTest[]>(`${base}/lab/tests?includeInactive=true`), api<LabPackage[]>(`${base}/lab/packages?includeInactive=true`)]);
      setTests(t);
      setPackages(pk);
    }
    if (p.includes('radiology.catalogue.manage')) setServices(await api<RadService[]>(`${base}/radiology/services?includeInactive=true`));
  }), [base]);
  useEffect(() => { void load(); }, [load]);
  const tabs = [
    p.includes('lab.catalogue.manage') ? { id: 'tests' as const, label: 'Lab tests', count: tests?.length } : null,
    p.includes('lab.catalogue.manage') ? { id: 'packages' as const, label: 'Lab packages', count: packages?.length } : null,
    p.includes('radiology.catalogue.manage') ? { id: 'services' as const, label: 'Imaging', count: services?.length } : null,
  ].filter(Boolean) as Array<{ id: 'tests' | 'packages' | 'services'; label: string; count?: number }>;
  const toggle = (path: string, isActive: boolean) => act.run(async () => { await api(`${base}${path}`, { method: 'PATCH', body: { isActive } }); await load(); });

  return (
    <div className="max-w-6xl">
      <PageHeader
        title="Diagnostics catalogue"
        subtitle="Tests, reference ranges and prices for this hospital. Reference ranges must be set and checked by the laboratory."
        actions={tab === 'tests' ? <button className="btn-primary" onClick={() => setEditTest('new')}>New test</button> : tab === 'packages' ? <button className="btn-primary" onClick={() => setNewPackage(true)}>New package</button> : <button className="btn-primary" onClick={() => setEditService('new')}>New examination</button>}
      />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {tab === 'tests' ? (tests === null ? <div className="h-32 animate-pulse" /> : tests.length === 0 ? <Empty title="No tests yet" /> : (
          <table className="data"><thead><tr><th>Code</th><th>Test</th><th>Specimen</th><th>Parameters</th><th>Price</th><th /></tr></thead>
            <tbody>{tests.map((t) => (
              <tr key={t.id} className={t.isActive ? '' : 'opacity-60'}>
                <td className="font-mono text-xs">{t.code}</td>
                <td><b>{t.name}</b><span className="block text-xs text-muted">{t.category} · {t.turnaroundHours} h</span></td>
                <td className="text-sm">{t.specimenType}</td>
                <td className="text-xs text-muted">{t.parameters.filter((x) => x.isActive).map((x) => x.name).join(', ')}</td>
                <td>{money(t.price)}</td>
                <td className="whitespace-nowrap text-right"><button className="btn-ghost h-8 px-2 text-xs" onClick={() => setEditTest(t)}>Edit</button><button className="btn-ghost h-8 px-2 text-xs" onClick={() => toggle(`/lab/tests/${t.id}`, !t.isActive)}>{t.isActive ? 'Deactivate' : 'Activate'}</button></td>
              </tr>
            ))}</tbody></table>
        )) : tab === 'packages' ? (packages === null ? <div className="h-32 animate-pulse" /> : packages.length === 0 ? <Empty title="No packages yet" body="A package bundles tests at one price; the price is shared out over its tests on each order." /> : (
          <table className="data"><thead><tr><th>Code</th><th>Package</th><th>Tests</th><th>Price</th><th /></tr></thead>
            <tbody>{packages.map((k) => (
              <tr key={k.id} className={k.isActive ? '' : 'opacity-60'}>
                <td className="font-mono text-xs">{k.code}</td><td><b>{k.name}</b></td>
                <td className="text-xs text-muted">{k.tests.map((t) => t.name).join(', ')}</td>
                <td>{money(k.price)} <span className="text-xs text-muted line-through">{money(k.listPrice)}</span></td>
                <td className="text-right"><button className="btn-ghost h-8 px-2 text-xs" onClick={() => toggle(`/lab/packages/${k.id}`, !k.isActive)}>{k.isActive ? 'Deactivate' : 'Activate'}</button></td>
              </tr>
            ))}</tbody></table>
        )) : (services === null ? <div className="h-32 animate-pulse" /> : services.length === 0 ? <Empty title="No examinations yet" /> : (
          <table className="data"><thead><tr><th>Code</th><th>Examination</th><th>Modality</th><th>Slot</th><th>Price</th><th /></tr></thead>
            <tbody>{services.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'opacity-60'}>
                <td className="font-mono text-xs">{s.code}</td>
                <td><b>{s.name}</b>{s.preparationInstructions ? <span className="block text-xs text-muted">{s.preparationInstructions}</span> : null}</td>
                <td>{titleCase(s.modality)}</td><td>{s.durationMinutes} min</td><td>{money(s.price)}</td>
                <td className="whitespace-nowrap text-right"><button className="btn-ghost h-8 px-2 text-xs" onClick={() => setEditService(s)}>Edit</button><button className="btn-ghost h-8 px-2 text-xs" onClick={() => toggle(`/radiology/services/${s.id}`, !s.isActive)}>{s.isActive ? 'Deactivate' : 'Activate'}</button></td>
              </tr>
            ))}</tbody></table>
        ))}
      </div>
      {editTest ? <TestEditor hospital={hospital} test={editTest === 'new' ? null : editTest} onClose={() => setEditTest(null)} onSaved={() => { setEditTest(null); void load(); }} /> : null}
      {newPackage ? <PackageEditor hospital={hospital} tests={(tests ?? []).filter((t) => t.isActive)} onClose={() => setNewPackage(false)} onSaved={() => { setNewPackage(false); void load(); }} /> : null}
      {editService ? <ServiceEditor hospital={hospital} service={editService === 'new' ? null : editService} onClose={() => setEditService(null)} onSaved={() => { setEditService(null); void load(); }} /> : null}
    </div>
  );
}

function TestEditor({ hospital, test, onClose, onSaved }: { hospital: Hospital; test: LabTest | null; onClose: () => void; onSaved: () => void }) {
  const s = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
  const [f, setF] = useState({ code: test?.code ?? '', name: test?.name ?? '', category: test?.category ?? '', specimenType: test?.specimenType ?? '', price: s(test?.price), turnaroundHours: s(test?.turnaroundHours ?? 24), instructions: test?.instructions ?? '' });
  const [params, setParams] = useState<ParamRow[]>(() => test ? test.parameters.filter((x) => x.isActive).map((x) => ({
    code: x.code, name: x.name, unit: x.unit ?? '', valueType: x.valueType, options: x.options.join(', '), normalOptions: x.normalOptions.join(', '), decimals: String(x.decimals),
    ranges: x.ranges.length ? x.ranges.map((r) => ({ sex: r.sex ?? '', ageMinYears: s(r.ageMinYears), ageMaxYears: s(r.ageMaxYears), low: s(r.low), high: s(r.high), criticalLow: s(r.criticalLow), criticalHigh: s(r.criticalHigh), text: r.text ?? '' })) : [blankRange()],
  })) : [blankParam()]);
  const { busy, error, run } = useAction();
  const setP = (i: number, patch: Partial<ParamRow>) => setParams(params.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const setR = (i: number, k: number, patch: Partial<RangeRow>) => setP(i, { ranges: params[i]!.ranges.map((r, j) => (j === k ? { ...r, ...patch } : r)) });
  const body = () => ({
    ...(test ? {} : { code: f.code }),
    name: f.name, category: f.category, specimenType: f.specimenType, price: Number(f.price), turnaroundHours: Number(f.turnaroundHours), instructions: f.instructions || (test ? null : undefined),
    parameters: params.map((x) => ({
      code: x.code, name: x.name, unit: x.unit || undefined, valueType: x.valueType, decimals: Number(x.decimals || 0),
      options: x.valueType === 'OPTION' ? list(x.options) : [], normalOptions: x.valueType === 'OPTION' ? list(x.normalOptions) : [],
      ranges: x.ranges.filter((r) => Object.values(r).some((v) => v.trim() !== '')).map((r) => ({ sex: r.sex || undefined, ageMinYears: n(r.ageMinYears), ageMaxYears: n(r.ageMaxYears), low: n(r.low), high: n(r.high), criticalLow: n(r.criticalLow), criticalHigh: n(r.criticalHigh), text: r.text || undefined })),
    })),
  });
  const base = `/hospitals/${hospital.hospitalId}`;
  return (
    <Modal wide title={test ? `Edit ${test.name}` : 'New lab test'} onClose={onClose}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <div className="grid grid-cols-4 gap-2">
          <div><label className="field-label" htmlFor="t-code">Code</label><input id="t-code" className="field-input" disabled={Boolean(test)} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></div>
          <div className="col-span-3"><label className="field-label" htmlFor="t-name">Name</label><input id="t-name" className="field-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="t-cat">Category</label><input id="t-cat" className="field-input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Biochemistry" /></div>
          <div><label className="field-label" htmlFor="t-spec">Specimen</label><input id="t-spec" className="field-input" value={f.specimenType} onChange={(e) => setF({ ...f, specimenType: e.target.value })} placeholder="Serum" /></div>
          <div><label className="field-label" htmlFor="t-price">Price (₹)</label><input id="t-price" className="field-input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="t-tat">Turnaround (h)</label><input id="t-tat" className="field-input" inputMode="numeric" value={f.turnaroundHours} onChange={(e) => setF({ ...f, turnaroundHours: e.target.value })} /></div>
        </div>
        <div><label className="field-label" htmlFor="t-ins">Patient instructions (optional)</label><input id="t-ins" className="field-input" value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="e.g. Fast for 10–12 hours" /></div>

        <p className="text-sm font-semibold text-navy">Parameters</p>
        {params.map((x, i) => (
          <div key={i} className="rounded-md border border-line p-2">
            <div className="grid grid-cols-[90px_minmax(0,1fr)_90px_110px_70px_auto] items-end gap-2">
              <div><label className="field-label" htmlFor={`p-code-${i}`}>Code</label><input id={`p-code-${i}`} className="field-input h-8" value={x.code} onChange={(e) => setP(i, { code: e.target.value.toUpperCase() })} /></div>
              <div><label className="field-label" htmlFor={`p-name-${i}`}>Name</label><input id={`p-name-${i}`} className="field-input h-8" value={x.name} onChange={(e) => setP(i, { name: e.target.value })} /></div>
              <div><label className="field-label" htmlFor={`p-unit-${i}`}>Unit</label><input id={`p-unit-${i}`} className="field-input h-8" value={x.unit} onChange={(e) => setP(i, { unit: e.target.value })} /></div>
              <div><label className="field-label" htmlFor={`p-type-${i}`}>Type</label><select id={`p-type-${i}`} className="field-input h-8" value={x.valueType} onChange={(e) => setP(i, { valueType: e.target.value as ParamRow['valueType'] })}><option value="NUMERIC">Number</option><option value="OPTION">Choice</option><option value="TEXT">Text</option></select></div>
              <div><label className="field-label" htmlFor={`p-dec-${i}`}>Decimals</label><input id={`p-dec-${i}`} className="field-input h-8" value={x.decimals} onChange={(e) => setP(i, { decimals: e.target.value })} /></div>
              <button className="btn-ghost h-8 px-2 text-xs" disabled={params.length === 1} onClick={() => setParams(params.filter((_, j) => j !== i))}>Remove</button>
            </div>
            {x.valueType === 'OPTION' ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div><label className="field-label" htmlFor={`p-opt-${i}`}>Choices (comma separated)</label><input id={`p-opt-${i}`} className="field-input h-8" value={x.options} onChange={(e) => setP(i, { options: e.target.value })} placeholder="Nil, Trace, 1+, 2+" /></div>
                <div><label className="field-label" htmlFor={`p-norm-${i}`}>Normal choices</label><input id={`p-norm-${i}`} className="field-input h-8" value={x.normalOptions} onChange={(e) => setP(i, { normalOptions: e.target.value })} placeholder="Nil" /></div>
              </div>
            ) : null}
            {x.valueType !== 'OPTION' ? (
              <div className="mt-2">
                <p className="text-xs text-muted">Reference ranges — the most specific match by sex and age is used. Leave numbers empty for text parameters.</p>
                {x.ranges.map((r, k) => (
                  <div key={k} className="mt-1 grid grid-cols-8 gap-1">
                    <select aria-label="Sex" className="field-input h-8 text-xs" value={r.sex} onChange={(e) => setR(i, k, { sex: e.target.value })}><option value="">Any sex</option><option value="MALE">Male</option><option value="FEMALE">Female</option></select>
                    {(['ageMinYears', 'ageMaxYears', 'low', 'high', 'criticalLow', 'criticalHigh'] as const).map((key) => (
                      <input key={key} aria-label={key} placeholder={{ ageMinYears: 'Age from', ageMaxYears: 'Age below', low: 'Low', high: 'High', criticalLow: 'Critical <', criticalHigh: 'Critical >' }[key]} className="field-input h-8 text-xs" value={r[key]} disabled={x.valueType === 'TEXT' && !key.startsWith('age')} onChange={(e) => setR(i, k, { [key]: e.target.value })} />
                    ))}
                    <input aria-label="Range text" placeholder="or text" className="field-input h-8 text-xs" value={r.text} onChange={(e) => setR(i, k, { text: e.target.value })} />
                  </div>
                ))}
                <button className="mt-1 text-xs text-primary underline" onClick={() => setP(i, { ranges: [...x.ranges, blankRange()] })}>Add range</button>
              </div>
            ) : null}
          </div>
        ))}
        <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setParams([...params, blankParam()])}>Add parameter</button>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={async () => { if ((await run(() => api(test ? `${base}/lab/tests/${test.id}` : `${base}/lab/tests`, { method: test ? 'PATCH' : 'POST', body: body() }))) !== undefined) onSaved(); }}>Save test</button></div>
      </div>
    </Modal>
  );
}

function PackageEditor({ hospital, tests, onClose, onSaved }: { hospital: Hospital; tests: LabTest[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: '', name: '', price: '' });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { busy, error, run } = useAction();
  const list = tests.filter((t) => picked.has(t.id)).reduce((a, t) => a + t.price, 0);
  return (
    <Modal title="New lab package" onClose={onClose}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <div className="grid grid-cols-3 gap-2">
          <div><label className="field-label" htmlFor="k-code">Code</label><input id="k-code" className="field-input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></div>
          <div className="col-span-2"><label className="field-label" htmlFor="k-name">Name</label><input id="k-name" className="field-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        </div>
        <div className="max-h-56 overflow-y-auto rounded-md border border-line">{tests.map((t) => (
          <label key={t.id} className="flex cursor-pointer justify-between border-b border-line px-3 py-1.5 text-sm last:border-0"><span><input type="checkbox" className="mr-2" checked={picked.has(t.id)} onChange={() => { const s = new Set(picked); if (s.has(t.id)) s.delete(t.id); else s.add(t.id); setPicked(s); }} />{t.name}</span><span className="text-xs text-muted">{money(t.price)}</span></label>
        ))}</div>
        <div><label className="field-label" htmlFor="k-price">Package price (₹) · tests add up to {money(list)}</label><input id="k-price" className="field-input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || picked.size < 2} onClick={async () => { if ((await run(() => api(`/hospitals/${hospital.hospitalId}/lab/packages`, { body: { ...f, price: Number(f.price), testIds: [...picked] } }))) !== undefined) onSaved(); }}>Save package</button></div>
      </div>
    </Modal>
  );
}

function ServiceEditor({ hospital, service, onClose, onSaved }: { hospital: Hospital; service: RadService | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: service?.code ?? '', name: service?.name ?? '', modality: service?.modality ?? 'XRAY', bodyPart: service?.bodyPart ?? '', price: service ? String(service.price) : '', durationMinutes: String(service?.durationMinutes ?? 15), preparationInstructions: service?.preparationInstructions ?? '' });
  const { busy, error, run } = useAction();
  const body = { ...(service ? {} : { code: f.code, modality: f.modality }), name: f.name, bodyPart: f.bodyPart || undefined, price: Number(f.price), durationMinutes: Number(f.durationMinutes), preparationInstructions: f.preparationInstructions || (service ? null : undefined) };
  const base = `/hospitals/${hospital.hospitalId}`;
  return (
    <Modal title={service ? `Edit ${service.name}` : 'New imaging examination'} onClose={onClose}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <div className="grid grid-cols-3 gap-2">
          <div><label className="field-label" htmlFor="s-code">Code</label><input id="s-code" className="field-input" disabled={Boolean(service)} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></div>
          <div className="col-span-2"><label className="field-label" htmlFor="s-name">Name</label><input id="s-name" className="field-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <Select label="Modality" name="s-mod" disabled={Boolean(service)} value={f.modality} onChange={(e) => setF({ ...f, modality: e.target.value })}>{MODALITIES.map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}</Select>
          <div><label className="field-label" htmlFor="s-body">Body part</label><input id="s-body" className="field-input" value={f.bodyPart} onChange={(e) => setF({ ...f, bodyPart: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="s-dur">Slot (minutes)</label><input id="s-dur" className="field-input" value={f.durationMinutes} onChange={(e) => setF({ ...f, durationMinutes: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="s-price">Price (₹)</label><input id="s-price" className="field-input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        </div>
        <div><label className="field-label" htmlFor="s-prep">Preparation instructions</label><input id="s-prep" className="field-input" value={f.preparationInstructions} onChange={(e) => setF({ ...f, preparationInstructions: e.target.value })} placeholder="e.g. Full bladder; fast 6 hours" /></div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={async () => { if ((await run(() => api(service ? `${base}/radiology/services/${service.id}` : `${base}/radiology/services`, { method: service ? 'PATCH' : 'POST', body }))) !== undefined) onSaved(); }}>Save</button></div>
      </div>
    </Modal>
  );
}
