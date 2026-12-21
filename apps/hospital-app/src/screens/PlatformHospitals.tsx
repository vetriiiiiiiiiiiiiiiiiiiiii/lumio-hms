import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Empty, ErrorBox, Field, Modal, PageHeader } from '../components/ui';

interface HospitalRow { id: string; code: string; name: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE'; statusReason: string | null; city: string | null; abdmHipId: string | null }

/** Lumio platform administration: hospital lifecycle only. No patient data is reachable here. */
export function PlatformHospitals() {
  const [rows, setRows] = useState<HospitalRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [changing, setChanging] = useState<HospitalRow | null>(null);
  const [hip, setHip] = useState<HospitalRow | null>(null);
  const load = useCallback(() => api<HospitalRow[]>('/hospitals').then(setRows).catch(setError), []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Hospitals" subtitle="Activate or suspend hospitals on the Lumio platform. Suspension blocks all hospital operations immediately." />
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-40 animate-pulse" /> : rows.length === 0 ? <Empty title="No hospitals" /> : (
          <table className="data">
            <thead><tr><th>Hospital</th><th>Code</th><th>ABDM HIP id</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.id}>
                  <td><p className="font-medium text-navy">{h.name}</p><p className="text-xs text-muted">{h.city ?? ''}</p></td>
                  <td className="font-mono text-xs">{h.code}</td>
                  <td><span className="font-mono text-xs">{h.abdmHipId ?? '—'}</span> <button className="btn-ghost h-7 text-xs" onClick={() => setHip(h)}>{h.abdmHipId ? 'Change' : 'Set'}</button></td>
                  <td><span className={`badge ${h.status === 'ACTIVE' ? 'bg-success/10 text-success' : 'bg-critical/10 text-critical'}`}>{h.status}</span>{h.statusReason ? <p className="mt-1 text-xs text-muted">{h.statusReason}</p> : null}</td>
                  <td className="text-right"><button className="btn-ghost h-8" onClick={() => setChanging(h)}>{h.status === 'ACTIVE' ? 'Suspend' : 'Activate'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {hip ? <HipIdChange hospital={hip} onClose={() => setHip(null)} onDone={() => { setHip(null); void load(); }} /> : null}
      {changing ? <StatusChange hospital={changing} onClose={() => setChanging(null)} onDone={() => { setChanging(null); void load(); }} /> : null}
    </div>
  );
}

function StatusChange({ hospital, onClose, onDone }: { hospital: HospitalRow; onClose: () => void; onDone: () => void }) {
  const next = hospital.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/hospitals/${hospital.id}/status`, { method: 'PATCH', body: { status: next, reason } });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={`${next === 'SUSPENDED' ? 'Suspend' : 'Activate'} ${hospital.name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        {next === 'SUSPENDED' ? <p className="text-sm text-critical">All staff of this hospital lose access until it is activated again.</p> : null}
        <Field label="Reason (recorded in the audit log)" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus required minLength={3} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className={next === 'SUSPENDED' ? 'btn bg-critical text-white' : 'btn-primary'} disabled={busy || reason.trim().length < 3}>{busy ? 'Saving…' : 'Confirm'}</button></div>
      </form>
    </Modal>
  );
}

function HipIdChange({ hospital, onClose, onDone }: { hospital: HospitalRow; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(hospital.abdmHipId ?? '');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/platform/hospitals/${hospital.id}/abdm`, { method: 'PUT', body: { hipId: value.trim() || null } });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={`ABDM HIP id for ${hospital.name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <p className="text-sm text-muted">The Health Information Provider id ABDM issued when this hospital registered (its HFR facility). Leave it empty to stop sharing through ABDM.</p>
        <Field label="HIP id" name="hipId" value={value} onChange={(e) => setValue(e.target.value)} autoFocus pattern="[A-Za-z0-9._-]+" />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}
