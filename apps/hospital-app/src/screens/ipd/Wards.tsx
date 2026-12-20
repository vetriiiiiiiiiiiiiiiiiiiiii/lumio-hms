import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useLiveRefresh } from '../../lib/live';
import { ADM_STYLE, BED_STYLE, type Admission, type BedTile, type WardRow } from '../../lib/ipd';
import type { PatientSummary } from '../../lib/types';
import { age, Empty, ErrorBox, Field, fieldErrors, fmtDateTime, Modal, PageHeader, Select, Tabs, titleCase, useAction } from '../../components/ui';
import { PatientSearch } from '../reception/PatientPicker';
import type { Hospital } from '../Workspace';
import { AdmissionModal } from './AdmissionModal';

const wardType = (t: string) => (['ICU', 'HDU', 'NICU'].includes(t) ? t : titleCase(t));

type Tab = 'board' | 'admissions' | 'setup';

/** Inpatient operations: bed board, admissions and ward setup. */
export function Wards({ hospital, initial }: { hospital: Hospital; initial?: 'setup' }) {
  const can = (p: string) => hospital.permissions.includes(p);
  const [tab, setTab] = useState<Tab>(initial ?? (can('admission.read') ? 'board' : 'setup'));
  const [openId, setOpenId] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [tick, setTick] = useState(0);
  const tabs: Array<{ id: Tab; label: string }> = [];
  if (can('admission.read') || can('bed.manage')) tabs.push({ id: 'board', label: 'Bed board' });
  if (can('admission.read')) tabs.push({ id: 'admissions', label: 'Admissions' });
  if (can('bed.manage')) tabs.push({ id: 'setup', label: 'Wards & beds' });
  return (
    <div className="max-w-6xl">
      <PageHeader title="Wards & IPD" subtitle="A bed can hold one patient at a time; the database refuses double allocation."
        actions={can('admission.manage') ? <button className="btn-primary" onClick={() => setRequesting(true)}>Request admission</button> : null} />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'board' ? <Board key={tick} hospital={hospital} onOpen={setOpenId} /> : tab === 'admissions' ? <Admissions key={tick} hospital={hospital} onOpen={setOpenId} /> : <Setup hospital={hospital} />}
      {requesting ? <RequestModal hospital={hospital} onClose={(id) => { setRequesting(false); if (id) setOpenId(id); setTick((t) => t + 1); }} /> : null}
      {openId ? <AdmissionModal hospital={hospital} id={openId} onClose={() => { setOpenId(null); setTick((t) => t + 1); }} /> : null}
    </div>
  );
}

function Board({ hospital, onOpen }: { hospital: Hospital; onOpen: (id: string) => void }) {
  const [beds, setBeds] = useState<BedTile[] | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<BedTile[]>(`${base}/beds`).then(setBeds).catch(act.setError), [base]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(['ipd'], load);
  const canClean = ['bed.manage', 'admission.manage', 'nursing.observation.write'].some((p) => hospital.permissions.includes(p));
  const setStatus = (b: BedTile, status: string) => act.run(async () => { await api(`${base}/beds/${b.id}/status`, { method: 'PUT', body: { status } }); await load(); });
  if (beds === null) return <div className="card h-32 animate-pulse" />;
  if (beds.length === 0) return <Empty title="No beds set up" body="A hospital administrator adds wards and beds under Wards & beds." />;
  const wards = [...new Map(beds.map((b) => [b.ward.id, b.ward])).values()];
  return (
    <div className="space-y-5">
      <ErrorBox error={act.error} />
      <p className="flex flex-wrap gap-3 text-xs text-muted">{(['AVAILABLE', 'OCCUPIED', 'CLEANING', 'MAINTENANCE'] as const).map((s) => <span key={s} className="flex items-center gap-1"><span className={`inline-block h-3 w-3 rounded border ${BED_STYLE[s]}`} />{titleCase(s)} {beds.filter((b) => b.status === s).length}</span>)}</p>
      {wards.map((w) => (
        <section key={w.id}>
          <h2 className="mb-2 text-sm font-semibold">{w.name} <span className="font-normal text-muted">· {wardType(w.type)} · ₹{w.dailyRate.toLocaleString('en-IN')}/day</span></h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {beds.filter((b) => b.ward.id === w.id).map((b) => (
              <div key={b.id} className={`rounded-md border p-3 text-sm ${BED_STYLE[b.status]}`}>
                <div className="flex items-center justify-between"><b>{b.code}</b><span className="text-xs text-muted">{titleCase(b.status)}</span></div>
                {b.occupant ? (
                  <button className="mt-1 block w-full text-left" onClick={() => onOpen(b.occupant!.admissionId)}>
                    <span className="block font-medium text-primary hover:underline">{b.occupant.patient.fullName}</span>
                    <span className="block text-xs text-muted">{age(b.occupant.patient.dateOfBirth)} y · {b.occupant.attendingDoctor}</span>
                    {b.occupant.status === 'DISCHARGE_APPROVED' ? <span className="badge mt-1 bg-navy/10 text-navy">Going home</span> : null}
                  </button>
                ) : b.status === 'CLEANING' && canClean ? <button className="mt-2 text-xs text-primary hover:underline" disabled={act.busy} onClick={() => void setStatus(b, 'AVAILABLE')}>Mark clean</button>
                  : b.status === 'AVAILABLE' && hospital.permissions.includes('bed.manage') ? <button className="mt-2 text-xs text-muted hover:underline" disabled={act.busy} onClick={() => void setStatus(b, 'MAINTENANCE')}>Out of service</button>
                  : b.status === 'MAINTENANCE' && hospital.permissions.includes('bed.manage') ? <button className="mt-2 text-xs text-primary hover:underline" disabled={act.busy} onClick={() => void setStatus(b, 'AVAILABLE')}>Back in service</button> : null}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Admissions({ hospital, onOpen }: { hospital: Hospital; onOpen: (id: string) => void }) {
  const [status, setStatus] = useState('current');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Admission[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Admission[]>(`${base}/admissions?status=${status}${mine ? '&mine=true' : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => { setRows(r); setError(null); }).catch(setError), [base, status, mine, q]);
  useLiveRefresh(['ipd'], load);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="field-input w-56" placeholder="Patient name or ID" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="field-input w-48" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="current">Current and requested</option><option value="REQUESTED">Waiting for a bed</option><option value="ADMITTED">In bed</option><option value="DISCHARGE_APPROVED">Discharge approved</option><option value="DISCHARGED">Discharged</option><option value="all">All</option>
        </select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> My patients</label>
      </div>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No admissions here" /> : (
          <table className="data"><thead><tr><th>Patient</th><th>Bed</th><th>Doctor</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((a) => (
              <tr key={a.id}>
                <td><b>{a.patient.fullName}</b><span className="block text-xs text-muted">{a.patient.globalPatientId} · {age(a.patient.dateOfBirth)} y · <span className="font-mono">{a.admissionNumber}</span></span></td>
                <td className="text-sm">{a.bed ? <>{a.bed.ward.name} · <b>{a.bed.code}</b><span className="block text-xs text-muted">since {fmtDateTime(a.bed.since)}</span></> : <span className="text-muted">{a.status === 'REQUESTED' ? 'Waiting for a bed' : '—'}</span>}</td>
                <td className="text-sm">{a.attendingDoctor.fullName}<span className="block text-xs text-muted">{a.department.name}{a.nurses.length ? ` · ${a.nurses.map((n) => n.fullName).join(', ')}` : ''}</span></td>
                <td><span className={`badge ${ADM_STYLE[a.status]}`}>{titleCase(a.status)}</span></td>
                <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => onOpen(a.id)}>Open</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
    </>
  );
}

interface Doctor { staffId: string; fullName: string; departments: Array<{ id: string; name: string }> }

function RequestModal({ hospital, onClose }: { hospital: Hospital; onClose: (id?: string) => void }) {
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [f, setF] = useState({ attendingDoctorStaffId: '', reason: '', provisionalDiagnosis: '' });
  const act = useAction();
  const errs = fieldErrors(act.error);
  const base = `/hospitals/${hospital.hospitalId}`;
  useEffect(() => { if (hospital.permissions.includes('appointment.read')) api<Doctor[]>(`${base}/doctors`).then(setDoctors).catch(() => undefined); }, [base]);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const a = await api<Admission>(`${base}/admissions`, { body: { patientId: patient!.id, attendingDoctorStaffId: f.attendingDoctorStaffId || undefined, reason: f.reason, provisionalDiagnosis: f.provisionalDiagnosis || undefined } });
      onClose(a.id);
    });
  };
  return (
    <Modal title="Request admission" onClose={() => onClose()}>
      <ErrorBox error={act.error} />
      {!patient ? <PatientSearch hospital={hospital} onPick={setPatient} autoFocus placeholder="Find the patient" /> : (
        <form onSubmit={save} className="space-y-3">
          <p className="text-sm"><b>{patient.fullName}</b> · {patient.globalPatientId} <button type="button" className="ml-2 text-xs text-primary" onClick={() => setPatient(null)}>Change</button></p>
          <Select label="Attending doctor" value={f.attendingDoctorStaffId} onChange={(e) => setF({ ...f, attendingDoctorStaffId: e.target.value })}>
            <option value="">Me (if I am a doctor)</option>
            {doctors.map((d) => <option key={d.staffId} value={d.staffId}>{d.fullName}{d.departments[0] ? ` · ${d.departments[0].name}` : ''}</option>)}
          </Select>
          <Field label="Reason for admission" required value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} error={errs.reason} />
          <Field label="Provisional diagnosis" value={f.provisionalDiagnosis} onChange={(e) => setF({ ...f, provisionalDiagnosis: e.target.value })} />
          <div className="flex justify-end"><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Request admission'}</button></div>
        </form>
      )}
    </Modal>
  );
}

function Setup({ hospital }: { hospital: Hospital }) {
  const [wards, setWards] = useState<WardRow[] | null>(null);
  const [f, setF] = useState({ code: '', name: '', type: 'GENERAL', floor: '', dailyRate: '' });
  const [bedCodes, setBedCodes] = useState<Record<string, string>>({});
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<WardRow[]>(`${base}/wards`).then(setWards).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);
  const addWard = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => { await api(`${base}/wards`, { body: { code: f.code.toUpperCase(), name: f.name, type: f.type, floor: f.floor || undefined, dailyRate: Number(f.dailyRate) } }); setF({ code: '', name: '', type: 'GENERAL', floor: '', dailyRate: '' }); await load(); });
  };
  const addBeds = (w: WardRow) => {
    const codes = (bedCodes[w.id] ?? '').split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean);
    if (!codes.length) return;
    void act.run(async () => { await api(`${base}/wards/${w.id}/beds`, { body: { codes } }); setBedCodes({ ...bedCodes, [w.id]: '' }); await load(); });
  };
  const rate = (w: WardRow) => {
    const v = window.prompt(`New daily rate for ${w.name} (₹). Applies to stays that start from now.`, String(w.dailyRate));
    if (v !== null && v !== '') void act.run(async () => { await api(`${base}/wards/${w.id}`, { method: 'PATCH', body: { dailyRate: Number(v) } }); await load(); });
  };
  return (
    <div className="space-y-4">
      <ErrorBox error={act.error} />
      <form onSubmit={addWard} className="card grid grid-cols-2 gap-3 p-4 md:grid-cols-6">
        <Field label="Code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
        <div className="md:col-span-2"><Field label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <Select label="Type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['GENERAL', 'SEMI_PRIVATE', 'PRIVATE', 'ICU', 'HDU', 'NICU', 'MATERNITY', 'ISOLATION', 'OTHER'].map((t) => <option key={t} value={t}>{wardType(t)}</option>)}</Select>
        <Field label="Rate ₹/day" type="number" min={0} step="0.01" required value={f.dailyRate} onChange={(e) => setF({ ...f, dailyRate: e.target.value })} />
        <div className="flex items-end"><button className="btn-primary w-full" disabled={act.busy}>Add ward</button></div>
      </form>
      <div className="card overflow-hidden">
        {wards === null ? <div className="h-24 animate-pulse" /> : wards.length === 0 ? <Empty title="No wards yet" /> : (
          <table className="data"><thead><tr><th>Ward</th><th>Rate</th><th>Beds</th><th>Add beds</th></tr></thead>
            <tbody>{wards.map((w) => (
              <tr key={w.id}>
                <td><b>{w.name}</b><span className="block text-xs text-muted">{w.code} · {wardType(w.type)}{w.floor ? ` · floor ${w.floor}` : ''}</span></td>
                <td>₹{w.dailyRate.toLocaleString('en-IN')} <button className="ml-1 text-xs text-primary" onClick={() => rate(w)}>Change</button></td>
                <td className="text-sm">{w.beds} · {w.available} free · {w.occupied} occupied{w.cleaning ? ` · ${w.cleaning} cleaning` : ''}{w.maintenance ? ` · ${w.maintenance} out of service` : ''}</td>
                <td><div className="flex gap-2"><input className="field-input w-40" placeholder="e.g. A1, A2, A3" aria-label={`Bed codes for ${w.name}`} value={bedCodes[w.id] ?? ''} onChange={(e) => setBedCodes({ ...bedCodes, [w.id]: e.target.value })} /><button className="btn-secondary" disabled={act.busy} onClick={() => addBeds(w)}>Add</button></div></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
    </div>
  );
}
