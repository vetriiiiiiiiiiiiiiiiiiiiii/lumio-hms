import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, Select, useAction } from '../../components/ui';
import { PERMISSION_LABEL, STATUS_LABEL, STATUS_STYLE, type Grant } from '../admin/SupportAccess';

const GRANTABLE = Object.keys(PERMISSION_LABEL);

/** A Lumio support engineer's requests to hospitals. Approved access shows up as that hospital in the sidebar. */
export function PlatformSupport({ onAccessChanged }: { onAccessChanged: () => void }) {
  const [rows, setRows] = useState<Grant[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [withdrawing, setWithdrawing] = useState<Grant | null>(null);
  const [reason, setReason] = useState('');
  const act = useAction();
  const load = useCallback(() => api<Grant[]>('/platform/support-access').then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="max-w-5xl">
      <PageHeader title="Support access" subtitle="Ask a hospital for time-limited access to settings, staff and figures. The hospital decides; patient records are never included." actions={<button className="btn-primary" onClick={() => setAsking(true)}>New request</button>} />
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {!rows ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="No requests yet" /> : (
          <table className="data"><thead><tr><th>Hospital</th><th>Reason</th><th>Access</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((g) => (
              <tr key={g.id}>
                <td><b>{g.hospital.name}</b><span className="block text-xs text-muted">{fmtDateTime(g.requestedAt)}</span></td>
                <td className="text-sm">{g.reason}</td>
                <td className="text-xs">{g.permissions.map((p) => PERMISSION_LABEL[p] ?? p).join(', ')}{g.expiresAt && g.status === 'ACTIVE' ? <span className="block text-muted">until {fmtDateTime(g.expiresAt)}</span> : null}</td>
                <td><span className={`badge ${STATUS_STYLE[g.status] ?? ''}`}>{STATUS_LABEL[g.status] ?? g.status}</span></td>
                <td className="text-right">{g.status === 'REQUESTED' || g.status === 'ACTIVE' ? <button className="btn-ghost h-8 px-3 text-xs" onClick={() => { setReason(''); setWithdrawing(g); }}>{g.status === 'ACTIVE' ? 'End now' : 'Withdraw'}</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {asking ? <RequestDialog onClose={() => setAsking(false)} onDone={() => { setAsking(false); void load(); }} /> : null}
      {withdrawing ? (
        <Modal title={withdrawing.status === 'ACTIVE' ? 'End support access' : 'Withdraw request'} onClose={() => setWithdrawing(null)}>
          <ErrorBox error={act.error} />
          <label className="block text-sm"><span className="mb-1 block font-medium">Reason</span><input className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="mt-3 flex justify-end gap-2"><button className="btn-ghost" onClick={() => setWithdrawing(null)}>Cancel</button><button className="btn-primary" disabled={act.busy || reason.trim().length < 3} onClick={() => void act.run(async () => { await api(`/platform/support-access/${withdrawing.id}/revoke`, { body: { reason } }); setWithdrawing(null); await load(); onAccessChanged(); })}>Confirm</button></div>
        </Modal>
      ) : null}
    </div>
  );
}

function RequestDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [hospitals, setHospitals] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [hospitalId, setHospitalId] = useState('');
  const [reason, setReason] = useState('');
  const [perms, setPerms] = useState<string[]>(['hospital.read']);
  const [minutes, setMinutes] = useState(60);
  const act = useAction();
  useEffect(() => { api<typeof hospitals>('/platform/support-access/hospitals').then((r) => { setHospitals(r); setHospitalId(r[0]?.id ?? ''); }).catch(act.setError); }, []);
  return (
    <Modal title="Request support access" onClose={onClose}>
      <ErrorBox error={act.error} />
      <div className="space-y-3 text-sm">
        <Select label="Hospital" value={hospitalId} onChange={(e) => setHospitalId(e.target.value)}>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name} ({h.code})</option>)}</Select>
        <label className="block"><span className="mb-1 block font-medium">Why (the hospital sees this)</span><textarea className="field-input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div><p className="mb-1 font-medium">Access needed</p>{GRANTABLE.map((p) => <label key={p} className="mr-4 inline-flex items-center gap-2"><input type="checkbox" checked={perms.includes(p)} onChange={(e) => setPerms(e.target.checked ? [...perms, p] : perms.filter((x) => x !== p))} /> {PERMISSION_LABEL[p]}</label>)}</div>
        <Select label="For" value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))}>{[15, 30, 60, 120, 240, 480].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}</Select>
        <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={act.busy || !hospitalId || reason.trim().length < 10 || perms.length === 0} onClick={() => void act.run(async () => { await api('/platform/support-access', { body: { hospitalId, reason, permissions: perms, durationMinutes: minutes } }); onDone(); })}>Send request</button></div>
      </div>
    </Modal>
  );
}
