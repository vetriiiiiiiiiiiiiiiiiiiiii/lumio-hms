import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { PatientSummary } from '../../lib/types';
import { Empty, ErrorBox, fmtDateTime, PageHeader, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface MergeRequest { id: string; status: string; reason: string; createdAt: string; decidedAt: string | null; decisionNote: string | null; requestedById: string; survivingPatient: PatientSummary; mergedPatient: PatientSummary }

/** Duplicate records waiting for a second person's approval (patient.merge). */
export function Merges({ hospital, myUserId }: { hospital: Hospital; myUserId: string }) {
  const [status, setStatus] = useState<'REQUESTED' | 'APPROVED' | 'REJECTED'>('REQUESTED');
  const [rows, setRows] = useState<MergeRequest[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const canDecide = hospital.permissions.includes('patient.merge');
  const base = `/hospitals/${hospital.hospitalId}/patient-merges`;
  const load = useCallback(() => api<MergeRequest[]>(`${base}?status=${status}`).then(setRows).catch(setError), [base, status]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  const act = useAction();
  const decide = (r: MergeRequest, decision: 'APPROVE' | 'REJECT') => {
    if (decision === 'APPROVE' && !window.confirm(`Merge ${r.mergedPatient.globalPatientId} into ${r.survivingPatient.globalPatientId}? Appointments, contacts and history move to the kept record. The merged record is kept for audit and cannot be used again.`)) return;
    void act.run(async () => { await api(`${base}/${r.id}/decision`, { body: { decision } }); await load(); });
  };
  return (
    <div className="max-w-5xl">
      <PageHeader title="Duplicate records" subtitle="Merges need a second person to approve. Nothing is merged automatically." />
      <Tabs value={status} onChange={setStatus} tabs={[{ id: 'REQUESTED', label: 'Waiting' }, { id: 'APPROVED', label: 'Merged' }, { id: 'REJECTED', label: 'Rejected' }]} />
      <ErrorBox error={error ?? act.error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="Nothing here" /> : (
          <table className="data">
            <thead><tr><th>Keep</th><th>Merge in</th><th>Reason</th><th>Requested</th>{status === 'REQUESTED' && canDecide ? <th /> : <th>Decided</th>}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><span className="font-medium">{r.survivingPatient.fullName}</span><span className="block font-mono text-xs text-muted">{r.survivingPatient.globalPatientId} · {r.survivingPatient.dateOfBirth}</span></td>
                <td><span className="font-medium">{r.mergedPatient.fullName}</span><span className="block font-mono text-xs text-muted">{r.mergedPatient.globalPatientId} · {r.mergedPatient.dateOfBirth}</span></td>
                <td className="max-w-xs text-sm">{r.reason}</td>
                <td className="text-sm">{fmtDateTime(r.createdAt)}</td>
                {status === 'REQUESTED' && canDecide ? (
                  <td className="whitespace-nowrap text-right">
                    {r.requestedById === myUserId ? <span className="text-xs text-muted">Needs another approver</span> : (<>
                      <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => decide(r, 'APPROVE')}>Approve merge</button>
                      <button className="btn-ghost h-8 px-2 text-xs" disabled={act.busy} onClick={() => decide(r, 'REJECT')}>Reject</button>
                    </>)}
                  </td>
                ) : <td className="text-sm">{r.decidedAt ? fmtDateTime(r.decidedAt) : titleCase(r.status)}</td>}
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
