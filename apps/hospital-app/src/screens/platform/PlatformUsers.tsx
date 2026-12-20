import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, useAction } from '../../components/ui';

interface PUser { id: string; name: string; email: string; status: string; mfaEnabled: boolean; lastLoginAt: string | null; roles: Array<{ code: string; name: string }> }

/** Lumio platform accounts. Disabling one signs it out everywhere at once. */
export function PlatformUsers({ myId }: { myId: string }) {
  const [rows, setRows] = useState<PUser[] | null>(null);
  const [changing, setChanging] = useState<PUser | null>(null);
  const [resetting, setResetting] = useState<PUser | null>(null);
  const [reason, setReason] = useState('');
  const act = useAction();
  const load = useCallback(() => api<PUser[]>('/platform/users').then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="max-w-5xl">
      <PageHeader title="Platform accounts" subtitle="Lumio staff with platform roles. Platform roles never include patient records." />
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {!rows ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No platform accounts" /> : (
          <table className="data"><thead><tr><th>Name</th><th>Roles</th><th>Two-factor</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((u) => (
              <tr key={u.id}>
                <td><b>{u.name}</b><span className="block text-xs text-muted">{u.email}</span></td>
                <td className="text-sm">{u.roles.map((r) => r.name).join(', ') || '—'}</td>
                <td className="text-sm">{u.mfaEnabled ? <>On{u.id !== myId ? <button className="ml-2 text-xs text-primary hover:underline" onClick={() => { setReason(''); setResetting(u); }}>Reset…</button> : null}</> : <span className="text-warning">Not set up</span>}</td>
                <td className="text-xs">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'Never'}</td>
                <td><span className={`badge ${u.status === 'ACTIVE' ? 'bg-success/10 text-success' : 'bg-critical/10 text-critical'}`}>{u.status}</span></td>
                <td className="text-right">{u.id !== myId && u.status !== 'PENDING' ? <button className="btn-secondary h-8 px-3 text-xs" onClick={() => { setReason(''); setChanging(u); }}>{u.status === 'ACTIVE' ? 'Disable' : 'Enable'}</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {resetting ? (
        <Modal title={`Reset two-factor for ${resetting.name}`} onClose={() => setResetting(null)}>
          <ErrorBox error={act.error} />
          <p className="mb-2 text-sm">Only after confirming it is really them. They are signed out everywhere, emailed, and set up two-factor again at their next sign-in.</p>
          <label className="block text-sm"><span className="mb-1 block font-medium">How you confirmed their identity (kept in the audit log)</span><input className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="mt-3 flex justify-end gap-2"><button className="btn-ghost" onClick={() => setResetting(null)}>Cancel</button><button className="btn-primary" disabled={act.busy || reason.trim().length < 10} onClick={() => void act.run(async () => { await api(`/platform/users/${resetting.id}/mfa-reset`, { body: { reason } }); setResetting(null); await load(); })}>Reset two-factor</button></div>
        </Modal>
      ) : null}
      {changing ? (
        <Modal title={`${changing.status === 'ACTIVE' ? 'Disable' : 'Enable'} ${changing.name}`} onClose={() => setChanging(null)}>
          <ErrorBox error={act.error} />
          {changing.status === 'ACTIVE' ? <p className="mb-2 text-sm">They are signed out on every device immediately.</p> : null}
          <label className="block text-sm"><span className="mb-1 block font-medium">Reason (kept in the audit log)</span><input className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="mt-3 flex justify-end gap-2"><button className="btn-ghost" onClick={() => setChanging(null)}>Cancel</button><button className="btn-primary" disabled={act.busy || reason.trim().length < 3} onClick={() => void act.run(async () => { await api(`/platform/users/${changing.id}/status`, { method: 'PATCH', body: { status: changing.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE', reason } }); setChanging(null); await load(); })}>Confirm</button></div>
        </Modal>
      ) : null}
    </div>
  );
}
