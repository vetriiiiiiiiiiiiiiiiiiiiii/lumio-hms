import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { PatientSummary } from '../../lib/types';
import { age, Empty, ErrorBox, Field, fmtDateTime, Modal, PageHeader, StatusBadge, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';
import { PatientSearch } from './PatientPicker';
import { RegisterPatient } from './RegisterPatient';
import { BookAppointment } from './BookAppointment';
import { AbdmPanel } from './Abdm';

interface Profile {
  id: string;
  globalPatientId: string;
  fullName: string;
  dateOfBirth: string;
  gender: string | null;
  status: string;
  preferredLanguage: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  registrationSource: string;
  registeredAt: { id: string; name: string } | null;
  createdAt: string;
  hasPortalAccount: boolean;
  mergedInto: { id: string; globalPatientId: string; fullName: string } | null;
  contacts: Array<{ id: string; type: string; value: string; name: string | null; relationship: string | null; isPrimary: boolean; verified: boolean }>;
  consents: Array<{ id: string; type: string; status: string; grantedAt: string }>;
  recentAppointments: Array<{ id: string; appointmentNumber: string; startAt: string; status: string; source: string; doctorName: string; department: string }>;
}

export function Patients({ hospital }: { hospital: Hospital }) {
  const [registering, setRegistering] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const can = new Set(hospital.permissions);
  return (
    <div className="max-w-5xl">
      <PageHeader title="Patients" subtitle="One patient identity across all Lumio hospitals." actions={can.has('patient.register') ? <button className="btn-primary" onClick={() => setRegistering(true)}>Register patient</button> : null} />
      <div className="card p-4">
        <PatientSearch hospital={hospital} onPick={(p) => setSelected(p.id)} autoFocus />
      </div>
      {selected ? <PatientProfile hospital={hospital} patientId={selected} onOpen={setSelected} /> : (
        <div className="card mt-4"><Empty title="Find a patient" body="Search by Global Patient ID, mobile number, email or name. Results show masked contact details; opening a profile is recorded in the audit log." /></div>
      )}
      {registering ? <RegisterPatient hospital={hospital} onClose={() => setRegistering(false)} onRegistered={(p) => { setRegistering(false); setSelected(p.id); }} /> : null}
    </div>
  );
}

function PatientProfile({ hospital, patientId, onOpen }: { hospital: Hospital; patientId: string; onOpen: (id: string) => void }) {
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [merging, setMerging] = useState(false);
  const can = new Set(hospital.permissions);
  const load = useCallback(() => api<Profile>(`/hospitals/${hospital.hospitalId}/patients/${patientId}`).then(setP).catch(setError), [hospital.hospitalId, patientId]);
  useEffect(() => {
    setP(null);
    void load();
  }, [load]);

  if (error) return <div className="mt-4"><ErrorBox error={error} /></div>;
  if (!p) return <div className="card mt-4 h-48 animate-pulse" />;
  const active = p.status === 'ACTIVE';
  return (
    <div className="mt-4 space-y-4">
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-sm text-primary">{p.globalPatientId}</p>
            <h2 className="text-lg font-semibold text-navy">{p.fullName}</h2>
            <p className="text-sm text-muted">{age(p.dateOfBirth)} years · DOB {p.dateOfBirth}{p.gender ? ` · ${titleCase(p.gender)}` : ''} · Registered {fmtDateTime(p.createdAt)}{p.registeredAt ? ` at ${p.registeredAt.name}` : ''} via {titleCase(p.registrationSource)}</p>
          </div>
          <div className="flex gap-2">
            {active && can.has('appointment.create') ? <button className="btn-primary" onClick={() => setBooking(true)}>Book appointment</button> : null}
            {active && can.has('patient.update') ? <button className="btn-secondary" onClick={() => setEditing(true)}>Correct details</button> : null}
            {active && can.has('patient.update') ? <button className="btn-ghost" onClick={() => setMerging(true)}>Report duplicate</button> : null}
          </div>
        </div>
        {p.mergedInto ? (
          <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
            This record was merged into <button className="font-medium text-primary underline" onClick={() => onOpen(p.mergedInto!.id)}>{p.mergedInto.fullName} ({p.mergedInto.globalPatientId})</button>. Use that record.
          </div>
        ) : null}
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-3">
          {p.contacts.filter((c) => c.type !== 'EMERGENCY_CONTACT').map((c) => (
            <div key={c.id}><dt className="text-xs text-muted">{c.type === 'PHONE' ? 'Mobile' : 'Email'}{c.isPrimary ? ' (primary)' : ''}</dt><dd>{c.value}{c.verified ? <span className="ml-1 text-xs text-success">verified</span> : null}</dd></div>
          ))}
          {p.contacts.filter((c) => c.type === 'EMERGENCY_CONTACT').map((c) => (
            <div key={c.id}><dt className="text-xs text-muted">Emergency contact</dt><dd>{c.name}{c.relationship ? ` (${c.relationship})` : ''} · {c.value}</dd></div>
          ))}
          <div><dt className="text-xs text-muted">Address</dt><dd>{[p.addressLine1, p.city, p.state, p.postalCode].filter(Boolean).join(', ') || '—'}</dd></div>
          <div><dt className="text-xs text-muted">Patient portal</dt><dd>{p.hasPortalAccount ? 'Has an account' : 'No account'}</dd></div>
          <div><dt className="text-xs text-muted">Consents</dt><dd>{p.consents.filter((c) => c.status === 'GRANTED').map((c) => titleCase(c.type)).join(', ') || '—'}</dd></div>
        </dl>
      </div>
      <div className="card overflow-hidden">
        <div className="border-b border-line px-5 py-3"><h3 className="font-semibold text-navy">Appointments at {hospital.name}</h3></div>
        {p.recentAppointments.length === 0 ? <Empty title="No appointments here yet" /> : (
          <table className="data">
            <thead><tr><th>When</th><th>Reference</th><th>Doctor</th><th>Department</th><th>Channel</th><th>Status</th></tr></thead>
            <tbody>{p.recentAppointments.map((a) => (
              <tr key={a.id}><td>{fmtDateTime(a.startAt)}</td><td className="font-mono text-xs">{a.appointmentNumber}</td><td>{a.doctorName}</td><td>{a.department}</td><td>{titleCase(a.source)}</td><td><StatusBadge status={a.status} /></td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <AbdmPanel hospital={hospital} patientId={p.id} active={active} />
      {editing ? <EditPatient hospital={hospital} p={p} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); }} /> : null}
      {booking ? <BookAppointment hospital={hospital} patient={{ id: p.id, globalPatientId: p.globalPatientId, fullName: p.fullName, dateOfBirth: p.dateOfBirth, gender: p.gender, status: p.status, city: p.city, mergedIntoId: null, phone: null, email: null }} onClose={() => setBooking(false)} onBooked={() => { setBooking(false); void load(); }} /> : null}
      {merging ? <RequestMerge hospital={hospital} p={p} onClose={() => setMerging(false)} /> : null}
    </div>
  );
}

function EditPatient({ hospital, p, onClose, onSaved }: { hospital: Hospital; p: Profile; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ fullName: p.fullName, dateOfBirth: p.dateOfBirth, addressLine1: p.addressLine1 ?? '', city: p.city ?? '', state: p.state ?? '', postalCode: p.postalCode ?? '', reason: '' });
  const { busy, error, run } = useAction();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const changes: Record<string, string | null> = {};
    if (f.fullName !== p.fullName) changes.fullName = f.fullName;
    if (f.dateOfBirth !== p.dateOfBirth) changes.dateOfBirth = f.dateOfBirth;
    for (const k of ['addressLine1', 'city', 'state', 'postalCode'] as const) if (f[k] !== (p[k] ?? '')) changes[k] = f[k] || null;
    await run(async () => {
      await api(`/hospitals/${hospital.hospitalId}/patients/${p.id}`, { method: 'PATCH', body: { ...changes, reason: f.reason } });
      onSaved();
    });
  }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Correct patient details" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <Field label="Full name" name="fullName" value={f.fullName} onChange={set('fullName')} required />
        <Field label="Date of birth" name="dateOfBirth" type="date" value={f.dateOfBirth} onChange={set('dateOfBirth')} required />
        <div className="grid grid-cols-2 gap-4"><Field label="Address" name="addressLine1" value={f.addressLine1} onChange={set('addressLine1')} /><Field label="City" name="city" value={f.city} onChange={set('city')} /></div>
        <div className="grid grid-cols-2 gap-4"><Field label="State" name="state" value={f.state} onChange={set('state')} /><Field label="PIN code" name="postalCode" value={f.postalCode} onChange={set('postalCode')} /></div>
        <Field label="Reason for the correction" name="reason" value={f.reason} onChange={set('reason')} required minLength={3} hint="Recorded in the audit log, e.g. “Spelling corrected from Aadhaar card”." />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save correction'}</button></div>
      </form>
    </Modal>
  );
}

function RequestMerge({ hospital, p, onClose }: { hospital: Hospital; p: Profile; onClose: () => void }) {
  const [other, setOther] = useState<PatientSummary | null>(null);
  const [keep, setKeep] = useState<'this' | 'other'>('this');
  const [reason, setReason] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!other) return;
    const [survivingPatientId, mergedPatientId] = keep === 'this' ? [p.id, other.id] : [other.id, p.id];
    await run(async () => {
      await api(`/hospitals/${hospital.hospitalId}/patient-merges`, { body: { survivingPatientId, mergedPatientId, reason } });
      setDone(true);
    });
  }
  if (done) return <Modal title="Merge requested" onClose={onClose}><p className="text-sm">A hospital administrator must approve the merge before anything changes. Both records stay usable until then.</p><div className="mt-4 flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div></Modal>;
  return (
    <Modal title="Report a duplicate record" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <p className="text-sm text-muted">Find the other record of <span className="font-medium text-ink">{p.fullName}</span>. A different person with merge approval rights must confirm.</p>
        {other ? (
          <div className="rounded-md border border-line p-3 text-sm">
            <p className="font-medium">{other.fullName} <span className="font-mono text-xs text-muted">{other.globalPatientId}</span></p>
            <p className="text-xs text-muted">DOB {other.dateOfBirth}</p>
            <button type="button" className="mt-1 text-xs text-primary underline" onClick={() => setOther(null)}>Choose another</button>
          </div>
        ) : <PatientSearch hospital={hospital} onPick={(x) => x.id !== p.id && setOther(x)} />}
        {other ? (
          <fieldset className="space-y-1 text-sm">
            <legend className="field-label">Record to keep</legend>
            <label className="flex gap-2"><input type="radio" checked={keep === 'this'} onChange={() => setKeep('this')} /> {p.globalPatientId} (this record)</label>
            <label className="flex gap-2"><input type="radio" checked={keep === 'other'} onChange={() => setKeep('other')} /> {other.globalPatientId}</label>
          </fieldset>
        ) : null}
        <Field label="Why are these the same person?" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} hint="At least 10 characters, e.g. “Same Aadhaar, registered twice with a spelling mistake”." />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !other}>{busy ? 'Sending…' : 'Request merge'}</button></div>
      </form>
    </Modal>
  );
}
