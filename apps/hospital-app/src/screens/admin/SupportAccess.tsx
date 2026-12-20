import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

export interface Grant {
  id: string; hospital: { id: string; name: string; code: string }; status: 'REQUESTED' | 'ACTIVE' | 'APPROVED' | 'REJECTED' | 'REVOKED' | 'EXPIRED';
  reason: string; permissions: string[]; requestedMinutes: number; requestedBy: { id: string; name: string; email: string }; approvedBy: { id: string; name: string } | null;
  requestedAt: string; decidedAt: string | null; expiresAt: string | null; revokedAt: string | null;
}

export const PERMISSION_LABEL: Record<string, string> = {
  'hospital.read': 'Hospital profile',
  'department.read': 'Departments',
  'staff.read': 'Staff list',
  'reports.read': 'Dashboard figures',
  'audit.read': 'Audit log',
  'notification.manage': 'Patient message settings',
  'voice_agent.manage': 'AI receptionist settings',
  'voice_agent.calls.read': 'AI call history',
};

export const STATUS_STYLE: Record<string, string> = { REQUESTED: 'bg-warning/10 text-warning', ACTIVE: 'bg-success/10 text-success', REJECTED: 'bg-canvas text-muted', REVOKED: 'bg-canvas text-muted', EXPIRED: 'bg-canvas text-muted' };
export const STATUS_LABEL: Record<string, string> = { REQUESTED: 'Waiting for approval', ACTIVE: 'Active', REJECTED: 'Rejected', REVOKED: 'Ended', EXPIRED: 'Expired' };

/** Lumio support asks; the hospital decides, narrows, and can end it at any time. No patient data is ever included. */
export function SupportAccess({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<Grant[] | null>(null);
  const [approving, setApproving] = useState<Grant | null>(null);
  const [ending, setEnding] = useState<{ g: Grant; kind: 'reject' | 'revoke' } | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/support-access`;
  const load = useCallback(() => api<Grant[]>(base).then(setRows).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Lumio support access" subtitle="Lumio staff can see this hospital only when you approve it: for a few hours, without patient records, and every action is in the audit log." />
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No requests" body="Requests from Lumio support appear here for you to approve or reject." /> : (
          <table className="data"><thead><tr><th>Request</th><th>Access</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((g) => (
              <tr key={g.id}>
                <td className="text-sm"><b>{g.requestedBy.name}</b><span className="block text-xs text-muted">{g.requestedBy.email} · {fmtDateTime(g.requestedAt)}</span><span className="mt-1 block">{g.reason}</span></td>
                <td className="text-xs">{g.permissions.map((p) => PERMISSION_LABEL[p] ?? p).join(', ')}<span className="block text-muted">{g.status === 'REQUESTED' ? `asked for ${g.requestedMinutes} min` : g.expiresAt ? `until ${fmtDateTime(g.expiresAt)}` : ''}</span></td>
                <td><span className={`badge ${STATUS_STYLE[g.status] ?? ''}`}>{STATUS_LABEL[g.status] ?? g.status}</span>{g.approvedBy ? <span className="block text-xs text-muted">by {g.approvedBy.name}</span> : null}</td>
                <td className="whitespace-nowrap text-right">
                  {g.status === 'REQUESTED' ? <><button className="btn-primary h-8 px-3 text-xs" onClick={() => setApproving(g)}>Review</button> <button className="btn-ghost h-8 px-3 text-xs" onClick={() => setEnding({ g, kind: 'reject' })}>Reject</button></> : null}
                  {g.status === 'ACTIVE' ? <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setEnding({ g, kind: 'revoke' })}>End now</button> : null}
                </td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {approving ? <ApproveDialog base={base} g={approving} canGrant={hospital.permissions} onClose={() => setApproving(null)} onDone={() => { setApproving(null); void load(); }} /> : null}
      {ending ? <EndDialog base={base} g={ending.g} kind={ending.kind} onClose={() => setEnding(null)} onDone={() => { setEnding(null); void load(); }} /> : null}
    </div>
  );
}

function ApproveDialog({ base, g, canGrant, onClose, onDone }: { base: string; g: Grant; canGrant: string[]; onClose: () => void; onDone: () => void }) {
  const [perms, setPerms] = useState(g.permissions.filter((p) => canGrant.includes(p)));
  const [minutes, setMinutes] = useState(Math.min(g.requestedMinutes, 480));
  const act = useAction();
  return (
    <Modal title="Approve support access" onClose={onClose}>
      <ErrorBox error={act.error} />
      <div className="space-y-3 text-sm">
        <p><b>{g.requestedBy.name}</b> ({g.requestedBy.email}) asks: “{g.reason}”</p>
        <div><p className="mb-1 font-medium">Allow</p>{g.permissions.map((p) => (
          <label key={p} className="flex items-center gap-2"><input type="checkbox" disabled={!canGrant.includes(p)} checked={perms.includes(p)} onChange={(e) => setPerms(e.target.checked ? [...perms, p] : perms.filter((x) => x !== p))} /> {PERMISSION_LABEL[p] ?? p}{!canGrant.includes(p) ? <span className="text-xs text-muted">(you do not have this yourself)</span> : null}</label>
        ))}</div>
        <label className="block"><span className="mb-1 block font-medium">For</span>
          <select className="field-input w-48" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{[15, 30, 60, 120, 240, 480].filter((m) => m <= Math.max(15, g.requestedMinutes)).map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}</select>
        </label>
        <p className="text-xs text-muted">Patient records, clinical notes, results, prescriptions and bills are never included. You can end access at any time.</p>
        <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={act.busy || perms.length === 0} onClick={() => void act.run(async () => { await api(`${base}/${g.id}/approve`, { body: { permissions: perms, durationMinutes: minutes } }); onDone(); })}>Approve</button></div>
      </div>
    </Modal>
  );
}

function EndDialog({ base, g, kind, onClose, onDone }: { base: string; g: Grant; kind: 'reject' | 'revoke'; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  return (
    <Modal title={kind === 'reject' ? 'Reject request' : 'End support access now'} onClose={onClose}>
      <ErrorBox error={act.error} />
      <label className="block text-sm"><span className="mb-1 block font-medium">Reason (kept in the audit log)</span><input className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="mt-3 flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={act.busy || reason.trim().length < 3} onClick={() => void act.run(async () => { await api(`${base}/${g.id}/${kind}`, { body: { reason } }); onDone(); })}>{kind === 'reject' ? 'Reject' : 'End access'}</button></div>
    </Modal>
  );
}
