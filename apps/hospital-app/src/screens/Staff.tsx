import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api } from '../lib/api';
import { Empty, ErrorBox, Field, fieldErrors, fmtDateTime, Modal, PageHeader } from '../components/ui';
import type { Hospital } from './Workspace';

interface StaffRow {
  id: string; userId: string; fullName: string; email: string; phone: string | null; accountStatus: string; staffStatus: string; mfaEnabled: boolean;
  designation: string | null; employeeCode: string | null; lastLoginAt: string | null;
  roles: Array<{ code: string; name: string }>; departments: Array<{ id: string; name: string }>;
}
interface Role { code: string; name: string; scope: string; description: string | null }
interface Dept { id: string; name: string }

export function Staff({ hospital, me }: { hospital: Hospital; me: MeResponse }) {
  const base = `/hospitals/${hospital.hospitalId}/staff`;
  const canManage = hospital.permissions.includes('staff.manage');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: StaffRow[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StaffRow | null>(null);

  const load = useCallback(() => api<{ items: StaffRow[]; total: number; pageSize: number }>(`${base}?page=${page}&pageSize=25`).then(setData).catch(setError), [base, page]);
  useEffect(() => {
    void load();
  }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="max-w-6xl">
      <PageHeader title="Staff & roles" subtitle={data ? `${data.total} people work at this hospital` : undefined} actions={canManage ? <button className="btn-primary" onClick={() => setAdding(true)}>Add staff member</button> : null} />
      <ErrorBox error={error} />
      <div className="card overflow-x-auto">
        {data === null ? <div className="h-40 animate-pulse" /> : data.items.length === 0 ? <Empty title="No staff yet" /> : (
          <table className="data">
            <thead><tr><th>Name</th><th>Roles</th><th>Departments</th><th>Status</th><th>Last sign-in</th>{canManage ? <th /> : null}</tr></thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id}>
                  <td><p className="font-medium text-navy">{s.fullName}</p><p className="text-xs text-muted">{s.email}{s.designation ? ` · ${s.designation}` : ''}</p></td>
                  <td><div className="flex flex-wrap gap-1">{s.roles.map((r) => <span key={r.code} className="badge bg-primary-subtle text-primary">{r.name}</span>)}</div></td>
                  <td className="text-muted">{s.departments.map((d) => d.name).join(', ') || '—'}</td>
                  <td><StatusBadge staff={s} /></td>
                  <td className="whitespace-nowrap text-muted">{fmtDateTime(s.lastLoginAt)}</td>
                  {canManage ? <td className="text-right">{s.userId !== me.id && s.staffStatus === 'ACTIVE' ? <button className="btn-ghost h-8" onClick={() => setEditing(s)}>Manage</button> : null}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {pages > 1 ? (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <button className="btn-secondary h-8" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="text-muted">Page {page} of {pages}</span>
          <button className="btn-secondary h-8" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      ) : null}
      {adding ? <AddStaff hospital={hospital} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
      {editing ? <ManageStaff hospital={hospital} staff={editing} onClose={() => setEditing(null)} onChanged={() => { setEditing(null); void load(); }} /> : null}
    </div>
  );
}

function StatusBadge({ staff }: { staff: StaffRow }) {
  if (staff.staffStatus !== 'ACTIVE') return <span className="badge bg-canvas text-muted">Deactivated</span>;
  if (staff.accountStatus === 'PENDING') return <span className="badge bg-warning/15 text-warning">Invitation sent</span>;
  if (staff.accountStatus === 'DISABLED') return <span className="badge bg-critical/10 text-critical">Disabled</span>;
  return <span className="badge bg-success/10 text-success">Active</span>;
}

function useHospitalRoles() {
  const [roles, setRoles] = useState<Role[]>([]);
  useEffect(() => {
    api<Role[]>('/roles').then((r) => setRoles(r.filter((x) => x.scope === 'HOSPITAL'))).catch(() => setRoles([]));
  }, []);
  return roles;
}

function AddStaff({ hospital, onClose, onSaved }: { hospital: Hospital; onClose: () => void; onSaved: () => void }) {
  const roles = useHospitalRoles();
  const [depts, setDepts] = useState<Dept[]>([]);
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', designation: '', employeeCode: '', roleCodes: [] as string[], departmentIds: [] as string[] });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ invitationEmailSent: boolean } | null>(null);
  const errs = fieldErrors(error);

  useEffect(() => {
    if (hospital.permissions.includes('department.read')) api<Dept[]>(`/hospitals/${hospital.hospitalId}/departments`).then(setDepts).catch(() => undefined);
  }, [hospital]);

  const toggle = (key: 'roleCodes' | 'departmentIds', v: string) =>
    setForm((f) => ({ ...f, [key]: f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v] }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, phone: form.phone || undefined, designation: form.designation || undefined, employeeCode: form.employeeCode || undefined };
      setResult(await api<{ invitationEmailSent: boolean }>(`/hospitals/${hospital.hospitalId}/staff`, { body }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <Modal title="Staff member added" onClose={onSaved}>
        <p className="text-sm text-ink">{form.fullName} has been added to {hospital.name}.</p>
        <p className="mt-2 text-sm text-muted">
          {result.invitationEmailSent
            ? `An invitation email was sent to ${form.email} to set a password (valid 72 hours).`
            : `The invitation email could not be sent (email is not configured on the server). ${form.email} can use “Forgot password” on hms.lumiodigital.store once email is set up.`}
        </p>
        <div className="mt-5 flex justify-end"><button className="btn-primary" onClick={onSaved}>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal title="Add staff member" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <Field label="Full name" name="fullName" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} error={errs.fullName} autoFocus required />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Work email" name="email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={errs.email} required />
          <Field label="Phone (optional)" name="phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} error={errs.phone} />
          <Field label="Designation (optional)" name="designation" value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
          <Field label="Employee code (optional)" name="employeeCode" value={form.employeeCode} onChange={(e) => setForm({ ...form, employeeCode: e.target.value })} />
        </div>
        <fieldset>
          <legend className="field-label">Roles</legend>
          <div className="grid max-h-48 grid-cols-2 gap-1 overflow-y-auto rounded-md border border-line p-2">
            {roles.map((r) => (
              <label key={r.code} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-canvas" title={r.description ?? ''}>
                <input type="checkbox" className="accent-primary" checked={form.roleCodes.includes(r.code)} onChange={() => toggle('roleCodes', r.code)} />{r.name}
              </label>
            ))}
          </div>
          {errs.roleCodes ? <p className="mt-1 text-xs text-critical">Choose at least one role</p> : null}
        </fieldset>
        {depts.length ? (
          <fieldset>
            <legend className="field-label">Departments</legend>
            <div className="flex flex-wrap gap-1.5">
              {depts.map((d) => (
                <button type="button" key={d.id} onClick={() => toggle('departmentIds', d.id)}
                  className={`badge border ${form.departmentIds.includes(d.id) ? 'border-primary bg-primary-subtle text-primary' : 'border-line bg-surface text-ink'}`}>{d.name}</button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="flex justify-end gap-2 pt-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || form.roleCodes.length === 0}>{busy ? 'Adding…' : 'Add and send invitation'}</button></div>
      </form>
    </Modal>
  );
}

function ManageStaff({ hospital, staff, onClose, onChanged }: { hospital: Hospital; staff: StaffRow; onClose: () => void; onChanged: () => void }) {
  const roles = useHospitalRoles();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [reason, setReason] = useState('');
  const base = `/hospitals/${hospital.hospitalId}/staff/${staff.id}`;
  const canResetMfa = hospital.permissions.includes('staff.mfa.reset');
  const held = new Set(staff.roles.map((r) => r.code));

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={staff.fullName} onClose={onClose}>
      <ErrorBox error={error} />
      <p className="field-label mt-1">Roles in {hospital.name}</p>
      <ul className="divide-y divide-line rounded-md border border-line">
        {roles.map((r) => (
          <li key={r.code} className="flex items-center justify-between px-3 py-2 text-sm">
            <span>{r.name}</span>
            {held.has(r.code) ? (
              <button className="btn-ghost h-7 text-critical" disabled={busy || held.size === 1} title={held.size === 1 ? 'A staff member needs at least one role' : ''}
                onClick={() => run(() => api(`${base}/roles/${r.code}`, { method: 'DELETE' }))}>Remove</button>
            ) : (
              <button className="btn-ghost h-7 text-primary" disabled={busy} onClick={() => run(() => api(`${base}/roles`, { body: { roleCode: r.code } }))}>Grant</button>
            )}
          </li>
        ))}
      </ul>
      {canResetMfa && staff.mfaEnabled ? (
        <div className="mt-5 rounded-md border border-line p-3">
          <p className="text-sm font-medium text-navy">Reset two-factor sign-in</p>
          <p className="mt-0.5 text-xs text-muted">Only when {staff.fullName} has lost their phone and their recovery codes, and you have confirmed it is really them (in person or by a call you placed). They are signed out everywhere and set two-factor up again at their next sign-in.</p>
          {resetting ? (
            <div className="mt-2 space-y-2">
              <label className="block text-sm"><span className="mb-1 block font-medium">How you confirmed it was them (kept in the audit log)</span>
                <input className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lost phone; identity checked in person at the front desk" /></label>
              <div className="flex gap-2">
                <button className="btn-primary h-8" disabled={busy || reason.trim().length < 10} onClick={() => run(() => api(`${base}/mfa-reset`, { body: { reason } }))}>Reset two-factor</button>
                <button className="btn-secondary h-8" onClick={() => setResetting(false)}>Cancel</button>
              </div>
            </div>
          ) : <button className="btn-secondary mt-2 h-8" onClick={() => { setReason(''); setResetting(true); }}>Reset two-factor…</button>}
        </div>
      ) : null}
      <div className="mt-5 rounded-md border border-critical/30 p-3">
        <p className="text-sm font-medium text-navy">Deactivate</p>
        <p className="mt-0.5 text-xs text-muted">{staff.fullName} immediately loses access to this hospital. Their history is kept.</p>
        {confirming ? (
          <div className="mt-2 flex gap-2">
            <button className="btn h-8 bg-critical text-white" disabled={busy} onClick={() => run(() => api(`${base}/deactivate`, { method: 'POST' }))}>Yes, deactivate</button>
            <button className="btn-secondary h-8" onClick={() => setConfirming(false)}>Keep</button>
          </div>
        ) : <button className="btn-secondary mt-2 h-8 text-critical" onClick={() => setConfirming(true)}>Deactivate…</button>}
      </div>
    </Modal>
  );
}
