import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Empty, ErrorBox, Field, fieldErrors, Modal, PageHeader, Select } from '../components/ui';
import type { Hospital } from './Workspace';

interface Department { id: string; code: string; name: string; type: string; description: string | null; isActive: boolean }
const TYPES = ['CLINICAL', 'DIAGNOSTIC', 'PHARMACY', 'BILLING', 'ADMINISTRATIVE', 'NURSING', 'OTHER'] as const;

export function Departments({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<Department[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const canManage = hospital.permissions.includes('department.manage');
  const base = `/hospitals/${hospital.hospitalId}/departments`;

  const load = useCallback(() => api<Department[]>(base).then(setRows).catch(setError), [base]);
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Departments" subtitle="Clinical, diagnostic and support departments of this hospital." actions={canManage ? <button className="btn-primary" onClick={() => setAdding(true)}>Add department</button> : null} />
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-40 animate-pulse" /> : rows.length === 0 ? <Empty title="No departments yet" body={canManage ? 'Add the first department.' : undefined} /> : (
          <table className="data">
            <thead><tr><th>Name</th><th>Code</th><th>Type</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="font-medium text-navy">{d.name}{d.description ? <p className="text-xs font-normal text-muted">{d.description}</p> : null}</td>
                  <td className="font-mono text-xs">{d.code}</td>
                  <td>{d.type.charAt(0) + d.type.slice(1).toLowerCase()}</td>
                  <td><span className={`badge ${d.isActive ? 'bg-success/10 text-success' : 'bg-canvas text-muted'}`}>{d.isActive ? 'Active' : 'Inactive'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {adding ? <AddDepartment base={base} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
    </div>
  );
}

function AddDepartment({ base, onClose, onSaved }: { base: string; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: '', code: '', type: 'CLINICAL', description: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(base, { body: { ...form, code: form.code.toUpperCase(), description: form.description || undefined } });
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Add department" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <Field label="Name" name="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errs.name} autoFocus required />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Code" name="code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} hint="e.g. CARDIO" error={errs.code} required />
          <Select label="Type" name="type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {TYPES.map((t) => <option key={t} value={t}>{t.charAt(0) + t.slice(1).toLowerCase()}</option>)}
          </Select>
        </div>
        <Field label="Description (optional)" name="description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="flex justify-end gap-2 pt-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Add department'}</button></div>
      </form>
    </Modal>
  );
}
