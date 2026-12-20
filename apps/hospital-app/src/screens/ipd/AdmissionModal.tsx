import { useCallback, useEffect, useState } from 'react';
import { SavedCopy } from '../../components/SavedCopy';
import { api, ApiError, saveNursingEntry } from '../../lib/api';
import { ADM_STYLE, DOSE_STYLE, type Admission, type BedTile, type Chart, type Mar } from '../../lib/ipd';
import { age, ErrorBox, Field, fmtDateTime, fmtTime, Modal, Select, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

type Tab = 'overview' | 'obs' | 'notes' | 'meds' | 'discharge';

/** One admission: bed and staff actions, the nursing chart, medication record and discharge. */
export function AdmissionModal({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [a, setA] = useState<Admission | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [chart, setChart] = useState<Chart | null>(null);
  const [chartError, setChartError] = useState<unknown>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const load = useCallback(() => act.run(async () => setA(await api<Admission>(`${base}/admissions/${id}`))), [base, id]);
  const loadChart = useCallback(async (reason?: string) => {
    try {
      setChart(await api<Chart>(`${base}/admissions/${id}/chart${reason ? `?breakGlassReason=${encodeURIComponent(reason)}` : ''}`));
      setChartError(null);
    } catch (e) {
      setChart(null);
      setChartError(e);
    }
  }, [base, id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (can('patient.clinical.read') && a && a.status !== 'REQUESTED' && a.status !== 'CANCELLED') void loadChart(); }, [a?.status, loadChart]);
  if (!a) return <Modal title="Admission" onClose={onClose}><ErrorBox error={act.error} /><div className="h-24 animate-pulse" /></Modal>;
  const live = a.status === 'ADMITTED' || a.status === 'DISCHARGE_APPROVED';
  const tabs: Array<{ id: Tab; label: string }> = [{ id: 'overview', label: 'Overview' }];
  if (can('patient.clinical.read') && a.status !== 'REQUESTED' && a.status !== 'CANCELLED') tabs.push({ id: 'obs', label: 'Observations' }, { id: 'notes', label: 'Notes' }, { id: 'meds', label: 'Medication' }, { id: 'discharge', label: 'Discharge summary' });
  const needsCare = chartError instanceof ApiError && chartError.code === 'CARE_RELATIONSHIP_REQUIRED';
  return (
    <Modal wide title={`${a.patient.fullName} · ${a.admissionNumber}`} onClose={onClose}>
      <p className="mb-2 text-sm text-muted">{a.patient.globalPatientId} · {age(a.patient.dateOfBirth)} y{a.patient.gender ? ` · ${titleCase(a.patient.gender)}` : ''} · {a.attendingDoctor.fullName}, {a.department.name} · <span className={`badge ${ADM_STYLE[a.status]}`}>{titleCase(a.status)}</span></p>
      <ErrorBox error={act.error} />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'overview' ? <Overview hospital={hospital} a={a} onChange={setA} /> : needsCare ? <BreakGlass onReason={(r) => void loadChart(r)} /> : chartError ? <ErrorBox error={chartError} /> : !chart ? <div className="h-24 animate-pulse" /> :
        tab === 'obs' ? <Observations hospital={hospital} a={a} chart={chart} live={live} onSaved={() => void loadChart()} /> :
        tab === 'notes' ? <Notes hospital={hospital} a={a} chart={chart} live={live} onSaved={() => void loadChart()} /> :
        tab === 'meds' ? <Medication hospital={hospital} a={a} chart={chart} live={live} onSaved={() => void loadChart()} /> :
        <Discharge hospital={hospital} a={a} chart={chart} onSaved={() => { void loadChart(); void load(); }} />}
    </Modal>
  );
}

function BreakGlass({ onReason }: { onReason: (r: string) => void }) {
  const [r, setR] = useState('');
  return (
    <div className="rounded-md border border-warning/40 bg-warning/5 p-4 text-sm">
      <p className="mb-2">You are not assigned to this patient. In an emergency you can open the chart; the reason is recorded and reviewed.</p>
      <div className="flex gap-2"><input className="field-input" placeholder="Emergency reason (at least 10 characters)" aria-label="Emergency reason" value={r} onChange={(e) => setR(e.target.value)} /><button className="btn-secondary" disabled={r.trim().length < 10} onClick={() => onReason(r.trim())}>Open chart</button></div>
    </div>
  );
}

function Overview({ hospital, a, onChange }: { hospital: Hospital; a: Admission; onChange: (a: Admission) => void }) {
  const [beds, setBeds] = useState<BedTile[]>([]);
  const [bedId, setBedId] = useState('');
  const [nurses, setNurses] = useState<Array<{ staffId: string; fullName: string }>>([]);
  const [nurseId, setNurseId] = useState('');
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const live = a.status === 'ADMITTED' || a.status === 'DISCHARGE_APPROVED';
  useEffect(() => {
    if (can('admission.manage') && (a.status === 'REQUESTED' || live)) api<BedTile[]>(`${base}/beds`).then((b) => setBeds(b.filter((x) => x.status === 'AVAILABLE'))).catch(() => undefined);
    if (can('nursing.assign') && live) api<Array<{ staffId: string; fullName: string }>>(`${base}/nurses`).then(setNurses).catch(() => undefined);
  }, [base, a.status]);
  const call = (path: string, body: unknown = {}, method?: string) => act.run(async () => { await api(`${base}/admissions/${a.id}${path}`, { body, method }); onChange(await api<Admission>(`${base}/admissions/${a.id}`)); });
  const reason = (label: string) => { const r = window.prompt(label); return r && r.trim().length >= 5 ? r.trim() : null; };
  const discharge = () => act.run(async () => {
    const res = await api<Admission>(`${base}/admissions/${a.id}/discharge`, { body: {} });
    onChange(res);
    const bills = res.billing?.invoices.length ? res.billing.invoices.map((i) => `${i.invoiceNumber}: ${titleCase(i.status)}, balance ₹${i.balance}`).join('\n') : '';
    window.alert(`Discharged. The bed is now marked for cleaning.\n${bills || res.billing?.note || ''}`);
  });
  return (
    <div className="space-y-4 text-sm">
      <ErrorBox error={act.error} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1">
        <dt className="text-muted">Reason</dt><dd>{a.reason}{a.provisionalDiagnosis ? ` · ${a.provisionalDiagnosis}` : ''}</dd>
        <dt className="text-muted">Requested</dt><dd>{fmtDateTime(a.requestedAt)} by {a.requestedBy}</dd>
        {a.admittedAt ? <><dt className="text-muted">Admitted</dt><dd>{fmtDateTime(a.admittedAt)}{a.visit ? ` · visit ${a.visit.visitNumber}` : ''}</dd></> : null}
        {a.bed ? <><dt className="text-muted">Bed</dt><dd>{a.bed.ward.name} · <b>{a.bed.code}</b> · ₹{a.bed.dailyRate}/day</dd></> : null}
        {a.dischargedAt ? <><dt className="text-muted">Discharged</dt><dd>{fmtDateTime(a.dischargedAt)}</dd></> : null}
        {a.cancelReason ? <><dt className="text-muted">Cancelled</dt><dd>{a.cancelReason}</dd></> : null}
      </dl>

      {a.status === 'REQUESTED' && can('admission.manage') ? (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-canvas p-3">
          <Select label="Free bed" value={bedId} onChange={(e) => setBedId(e.target.value)}><option value="">Choose…</option>{beds.map((b) => <option key={b.id} value={b.id}>{b.ward.name} · {b.code} · ₹{b.ward.dailyRate}/day</option>)}</Select>
          <button className="btn-primary" disabled={act.busy || !bedId} onClick={() => void call('/admit', { bedId })}>Admit</button>
          <button className="btn-ghost" disabled={act.busy} onClick={() => { const r = reason('Why is this request cancelled? (at least 5 characters)'); if (r) void call('/cancel', { reason: r }); }}>Cancel request</button>
        </div>
      ) : null}

      {live && can('admission.manage') ? (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-canvas p-3">
          <Select label="Move to bed" value={bedId} onChange={(e) => setBedId(e.target.value)}><option value="">Choose…</option>{beds.map((b) => <option key={b.id} value={b.id}>{b.ward.name} · {b.code}</option>)}</Select>
          <button className="btn-secondary" disabled={act.busy || !bedId} onClick={() => { const r = reason('Reason for moving the patient'); if (r) void call('/transfer', { bedId, reason: r }); }}>Transfer</button>
          {a.status === 'DISCHARGE_APPROVED' ? <button className="btn-primary" disabled={act.busy} onClick={() => { if (window.confirm('Discharge now? The bed is released and the chart closes.')) void discharge(); }}>Discharge</button> : <span className="text-xs text-muted">Discharge is available once the attending doctor approves it.</span>}
        </div>
      ) : null}

      {live ? (
        <div>
          <p className="mb-1 font-medium">Nurses</p>
          {a.nurses.length ? <ul className="mb-2">{a.nurses.map((n) => <li key={n.assignmentId} className="flex items-center justify-between py-0.5">{n.fullName} <span className="text-xs text-muted">since {fmtDateTime(n.since)}{can('nursing.assign') ? <button className="ml-2 text-critical" onClick={() => void call(`/nurses/${n.assignmentId}`, undefined, 'DELETE')}>End</button> : null}</span></li>)}</ul> : <p className="mb-2 text-muted">No nurse assigned.</p>}
          {can('nursing.assign') ? (
            <div className="flex gap-2">
              <select className="field-input w-56" aria-label="Nurse" value={nurseId} onChange={(e) => setNurseId(e.target.value)}><option value="">Me</option>{nurses.map((n) => <option key={n.staffId} value={n.staffId}>{n.fullName}</option>)}</select>
              <button className="btn-secondary" disabled={act.busy} onClick={() => void call('/nurses', { nurseStaffId: nurseId || undefined })}>Assign</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {a.bedHistory.length ? (
        <div><p className="mb-1 font-medium">Bed history</p>
          <ul className="text-xs text-muted">{a.bedHistory.map((h) => <li key={h.id}>{h.ward} · {h.bed} · {fmtDateTime(h.startAt)} – {h.endAt ? fmtDateTime(h.endAt) : 'now'} · ₹{h.dailyRate}/day{h.reason ? ` · ${h.reason}` : ''}</li>)}</ul></div>
      ) : null}
    </div>
  );
}

function Observations({ hospital, a, chart, live, onSaved }: { hospital: Hospital; a: Admission; chart: Chart; live: boolean; onSaved: () => void }) {
  const blank = { temperatureC: '', pulse: '', respiratoryRate: '', systolic: '', diastolic: '', spo2: '', painScore: '', consciousness: '', intakeMl: '', outputMl: '', note: '' };
  const [f, setF] = useState(blank);
  const [queued, setQueued] = useState(false);
  const act = useAction();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => [k, k === 'note' || k === 'consciousness' ? v : Number(v)]));
    void act.run(async () => {
      const r = await saveNursingEntry(`/hospitals/${hospital.hospitalId}/admissions/${a.id}/observations`, body, `Vitals · ${a.admissionNumber} · ${a.patient.fullName}`);
      setF(blank);
      setQueued(r.queued);
      if (!r.queued) onSaved();
    });
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const v = (x: number | null, unit = '') => (x === null ? '—' : `${x}${unit}`);
  return (
    <div className="space-y-3">
      {live && hospital.permissions.includes('nursing.observation.write') ? (
        <form onSubmit={save} className="grid grid-cols-3 gap-2 rounded-md bg-canvas p-3 md:grid-cols-6">
          <ErrorBox error={act.error} />
          {queued ? <QueuedNotice /> : null}
          <Field label="Temp °C" type="number" step="0.1" value={f.temperatureC} onChange={set('temperatureC')} />
          <Field label="Pulse" type="number" value={f.pulse} onChange={set('pulse')} />
          <Field label="Resp. rate" type="number" value={f.respiratoryRate} onChange={set('respiratoryRate')} />
          <Field label="BP systolic" type="number" value={f.systolic} onChange={set('systolic')} />
          <Field label="BP diastolic" type="number" value={f.diastolic} onChange={set('diastolic')} />
          <Field label="SpO₂ %" type="number" value={f.spo2} onChange={set('spo2')} />
          <Field label="Pain 0–10" type="number" min={0} max={10} value={f.painScore} onChange={set('painScore')} />
          <Select label="AVPU" value={f.consciousness} onChange={set('consciousness')}><option value="">—</option>{['ALERT', 'VOICE', 'PAIN', 'UNRESPONSIVE', 'CONFUSED'].map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}</Select>
          <Field label="Intake ml" type="number" value={f.intakeMl} onChange={set('intakeMl')} />
          <Field label="Output ml" type="number" value={f.outputMl} onChange={set('outputMl')} />
          <div className="col-span-2"><Field label="Note" value={f.note} onChange={set('note')} /></div>
          <div className="col-span-3 flex justify-end md:col-span-6"><button className="btn-primary" disabled={act.busy}>Record</button></div>
        </form>
      ) : null}
      <table className="data"><thead><tr><th>Time</th><th>T</th><th>P</th><th>RR</th><th>BP</th><th>SpO₂</th><th>Pain</th><th>I/O ml</th><th>Note</th></tr></thead>
        <tbody>{chart.observations.length === 0 ? <tr><td colSpan={9} className="text-muted">No observations yet.</td></tr> : chart.observations.map((o) => (
          <tr key={o.id}><td className="text-xs">{fmtDateTime(o.recordedAt)}<span className="block text-muted">{o.by}</span></td><td>{v(o.temperatureC)}</td><td>{v(o.pulse)}</td><td>{v(o.respiratoryRate)}</td><td>{o.systolic !== null ? `${o.systolic}/${o.diastolic}` : '—'}</td>
            <td className={o.spo2 !== null && o.spo2 < 94 ? 'font-semibold text-critical' : ''}>{v(o.spo2)}</td><td>{v(o.painScore)}</td><td className="text-xs">{o.intakeMl ?? '—'} / {o.outputMl ?? '—'}</td><td className="text-xs">{[o.consciousness ? titleCase(o.consciousness) : null, o.note].filter(Boolean).join(' · ')}</td></tr>
        ))}</tbody></table>
    </div>
  );
}

function Notes({ hospital, a, chart, live, onSaved }: { hospital: Hospital; a: Admission; chart: Chart; live: boolean; onSaved: () => void }) {
  const [f, setF] = useState({ kind: 'NOTE', text: '' });
  const [noteQueued, setNoteQueued] = useState(false);
  const act = useAction();
  const canWrite = live && (hospital.permissions.includes('nursing.observation.write') || hospital.permissions.includes('consultation.write'));
  return (
    <div className="space-y-3">
      {canWrite ? (
        <div className="space-y-2 rounded-md bg-canvas p-3">
          <ErrorBox error={act.error} />
          {noteQueued ? <QueuedNotice /> : null}
          <textarea className="field-input min-h-20" aria-label="Note" placeholder="Nursing note or shift handover" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
          <div className="flex justify-end gap-2">
            <select className="field-input w-40" aria-label="Kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="NOTE">Note</option><option value="HANDOVER">Shift handover</option></select>
            <button className="btn-primary" disabled={act.busy || f.text.trim().length < 3} onClick={() => void act.run(async () => {
              const r = await saveNursingEntry(`/hospitals/${hospital.hospitalId}/admissions/${a.id}/notes`, f, `${f.kind === 'HANDOVER' ? 'Handover' : 'Note'} · ${a.admissionNumber} · ${a.patient.fullName}`);
              setF({ kind: 'NOTE', text: '' });
              setNoteQueued(r.queued);
              if (!r.queued) onSaved();
            })}>Save</button>
          </div>
        </div>
      ) : null}
      <ul className="space-y-2">{chart.notes.length === 0 ? <li className="text-sm text-muted">No notes yet.</li> : chart.notes.map((n) => (
        <li key={n.id} className="rounded-md border border-line p-3 text-sm">{n.kind === 'HANDOVER' ? <span className="badge mb-1 bg-navy/10 text-navy">Handover</span> : null}<p className="whitespace-pre-wrap">{n.text}</p><p className="mt-1 text-xs text-muted">{n.by} · {fmtDateTime(n.at)}</p></li>
      ))}</ul>
    </div>
  );
}

function Medication({ hospital, a, chart, live, onSaved }: { hospital: Hospital; a: Admission; chart: Chart; live: boolean; onSaved: () => void }) {
  const [mar, setMar] = useState<Mar | null>(null);
  const [doseQueued, setDoseQueued] = useState(false);
  const [f, setF] = useState({ medicineName: '', strength: '', dose: '', route: 'Oral', frequency: '', times: '08:00', asNeeded: false, instructions: '' });
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/admissions/${a.id}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const loadMar = useCallback(() => api<Mar>(`${base}/mar`).then(setMar).catch(act.setError), [base]);
  useEffect(() => { void loadMar(); }, [loadMar]);
  const refresh = () => { void loadMar(); onSaved(); };
  const order = () => act.run(async () => {
    await api(`${base}/medication-orders`, { body: { medicineName: f.medicineName, strength: f.strength || undefined, dose: f.dose, route: f.route, frequency: f.frequency, scheduleTimes: f.asNeeded ? [] : f.times.split(/[\s,]+/).filter(Boolean), asNeeded: f.asNeeded, instructions: f.instructions || undefined } });
    setF({ ...f, medicineName: '', strength: '', dose: '', frequency: '', instructions: '' });
    refresh();
  });
  const record = (orderId: string, scheduledFor: string | undefined, status: string) => {
    const reason = status === 'ADMINISTERED' ? undefined : window.prompt(status === 'WITHHELD' ? 'Why was the dose withheld?' : 'Why was the dose missed?');
    if (status !== 'ADMINISTERED' && (!reason || reason.trim().length < 3)) return;
    void act.run(async () => {
      const r = await saveNursingEntry(`${base}/administrations`, { orderId, scheduledFor, status, reason: reason?.trim() }, `Dose ${status.toLowerCase()} · ${a.admissionNumber} · ${a.patient.fullName}`);
      setDoseQueued(r.queued);
      if (!r.queued) refresh();
    });
  };
  const stop = (id: string) => { const r = window.prompt('Why is this medicine stopped?'); if (r && r.trim().length >= 3) void act.run(async () => { await api(`${base}/medication-orders/${id}/stop`, { body: { reason: r.trim() } }); refresh(); }); };
  const give = live && can('nursing.medication.administer');
  return (
    <div className="space-y-4">
      <ErrorBox error={act.error} />
      {doseQueued ? <QueuedNotice /> : null}
      {live && can('prescription.create') ? (
        <div className="grid grid-cols-2 gap-2 rounded-md bg-canvas p-3 md:grid-cols-4">
          <Field label="Medicine" value={f.medicineName} onChange={(e) => setF({ ...f, medicineName: e.target.value })} />
          <Field label="Strength" value={f.strength} onChange={(e) => setF({ ...f, strength: e.target.value })} />
          <Field label="Dose" value={f.dose} onChange={(e) => setF({ ...f, dose: e.target.value })} />
          <Field label="Route" value={f.route} onChange={(e) => setF({ ...f, route: e.target.value })} />
          <Field label="Frequency" placeholder="Twice daily" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })} />
          <Field label="Dose times (24 h)" placeholder="08:00, 20:00" disabled={f.asNeeded} value={f.times} onChange={(e) => setF({ ...f, times: e.target.value })} />
          <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.asNeeded} onChange={(e) => setF({ ...f, asNeeded: e.target.checked })} /> As needed</label>
          <div className="flex items-end"><button className="btn-primary w-full" disabled={act.busy || !f.medicineName || !f.dose || !f.frequency} onClick={() => void order()}>Chart medicine</button></div>
        </div>
      ) : null}
      <p className="text-sm font-medium">Today{mar ? ` (${mar.date})` : ''}</p>
      {mar === null ? <div className="h-16 animate-pulse" /> : mar.orders.length === 0 ? <p className="text-sm text-muted">Nothing charted for today.</p> : (
        <table className="data"><thead><tr><th>Medicine</th><th>Doses</th><th /></tr></thead>
          <tbody>{mar.orders.map((o) => (
            <tr key={o.orderId}>
              <td><b>{o.medicine}</b><span className="block text-xs text-muted">{o.dose} · {o.route} · {o.frequency}{o.instructions ? ` · ${o.instructions}` : ''}{o.stoppedAt ? ' · stopped' : ''}</span></td>
              <td className="space-y-1">
                {o.doses.map((d) => (
                  <div key={d.scheduledFor} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="w-16 whitespace-nowrap font-mono">{fmtTime(d.scheduledFor)}</span>
                    <span className={`badge ${DOSE_STYLE[d.status]}`}>{titleCase(d.status)}</span>
                    {d.recordedBy ? <span className="text-muted">{d.recordedBy}{d.reason ? ` · ${d.reason}` : ''}</span> : give ? <>
                      <button className="text-primary hover:underline" disabled={act.busy} onClick={() => record(o.orderId, d.scheduledFor, 'ADMINISTERED')}>Given</button>
                      <button className="text-warning hover:underline" disabled={act.busy} onClick={() => record(o.orderId, d.scheduledFor, 'WITHHELD')}>Withheld</button>
                      <button className="text-critical hover:underline" disabled={act.busy} onClick={() => record(o.orderId, d.scheduledFor, 'MISSED')}>Missed</button></> : null}
                  </div>
                ))}
                {o.asNeeded ? <div className="text-xs">{o.asNeededDoses.map((p, i) => <span key={i} className="mr-2">Given {p.administeredAt ? fmtTime(p.administeredAt) : ''} ({p.recordedBy})</span>)}{give && !o.stoppedAt ? <button className="text-primary hover:underline" disabled={act.busy} onClick={() => record(o.orderId, undefined, 'ADMINISTERED')}>Give a dose now</button> : null}</div> : null}
              </td>
              <td className="text-right">{live && can('prescription.create') && !o.stoppedAt ? <button className="btn-ghost h-8 px-3 text-xs" onClick={() => stop(o.orderId)}>Stop</button> : null}</td>
            </tr>
          ))}</tbody></table>
      )}
      {chart.medicationOrders.some((m) => m.stoppedAt) ? <p className="text-xs text-muted">Stopped: {chart.medicationOrders.filter((m) => m.stoppedAt).map((m) => `${m.medicineName} (${m.stopReason})`).join(' · ')}</p> : null}
    </div>
  );
}

function Discharge({ hospital, a, chart, onSaved }: { hospital: Hospital; a: Admission; chart: Chart; onSaved: () => void }) {
  const s = chart.dischargeSummary;
  const [f, setF] = useState({ finalDiagnosis: s?.finalDiagnosis ?? '', courseInHospital: s?.courseInHospital ?? '', conditionAtDischarge: s?.conditionAtDischarge ?? '', dischargeMedications: s?.dischargeMedications ?? '', followUpInstructions: s?.followUpInstructions ?? '' });
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/admissions/${a.id}`;
  const isAttending = hospital.permissions.includes('admission.discharge.approve');
  const editable = isAttending && (a.status === 'ADMITTED' || a.status === 'DISCHARGE_APPROVED') && s?.status !== 'FINAL';
  const area = (k: keyof typeof f, label: string, rows = 3) => (
    <label className="block text-sm"><span className="mb-1 block font-medium">{label}</span><textarea className="field-input" rows={rows} disabled={!editable} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  const save = () => act.run(async () => { await api(`${base}/discharge-summary`, { method: 'PUT', body: { ...f, dischargeMedications: f.dischargeMedications || undefined, followUpInstructions: f.followUpInstructions || undefined } }); onSaved(); });
  return (
    <div className="space-y-3">
      <ErrorBox error={act.error} />
      {s ? <p className="flex items-center justify-between text-xs text-muted"><span>{s.status === 'FINAL' ? `Signed by ${s.finalizedBy} on ${fmtDateTime(s.finalizedAt)}. ${s.releasedToPatient ? 'Visible to the patient.' : 'Not yet released to the patient.'}` : `Draft by ${s.author}.`}</span>{s.status === 'FINAL' && s.releasedToPatient ? <SavedCopy hospitalId={hospital.hospitalId} sourceId={a.id} kind="DISCHARGE_SUMMARY" className="btn-ghost text-xs" /> : null}</p> : <p className="text-xs text-muted">No summary written yet.</p>}
      {area('finalDiagnosis', 'Final diagnosis', 2)}
      {area('courseInHospital', 'Course in hospital', 5)}
      {area('conditionAtDischarge', 'Condition at discharge', 2)}
      {area('dischargeMedications', 'Medicines to continue', 3)}
      {area('followUpInstructions', 'Follow-up instructions', 2)}
      <div className="flex flex-wrap justify-end gap-2">
        {editable ? <button className="btn-secondary" disabled={act.busy} onClick={() => void save()}>Save draft</button> : null}
        {editable && s ? <button className="btn-primary" disabled={act.busy} onClick={() => { if (window.confirm('Sign the summary? It cannot be changed afterwards. It will be released to the patient.')) void act.run(async () => { await api(`${base}/discharge-summary`, { method: 'PUT', body: { ...f, dischargeMedications: f.dischargeMedications || undefined, followUpInstructions: f.followUpInstructions || undefined } }); await api(`${base}/discharge-summary/finalize`, { body: { releasedToPatient: true } }); onSaved(); }); }}>Sign & release</button> : null}
        {isAttending && s?.status === 'FINAL' && !s.releasedToPatient ? <button className="btn-secondary" disabled={act.busy} onClick={() => void act.run(async () => { await api(`${base}/discharge-summary/release`, { body: {} }); onSaved(); })}>Release to patient</button> : null}
        {isAttending && a.status === 'ADMITTED' && s?.status === 'FINAL' ? <button className="btn-primary" disabled={act.busy} onClick={() => void act.run(async () => { await api(`/hospitals/${hospital.hospitalId}/admissions/${a.id}/approve-discharge`, { body: {} }); onSaved(); })}>Approve discharge</button> : null}
      </div>
    </div>
  );
}

/** Shown after an entry was saved on this computer because the server could not be reached. */
function QueuedNotice() {
  return <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-sm text-ink" role="status">Saved on this computer only. It will be sent when the connection returns; until then it is not on the chart.</p>;
}
