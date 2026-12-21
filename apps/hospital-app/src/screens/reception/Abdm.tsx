import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, Field, fmtDateTime, Modal, StatusBadge, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface Summary {
  connected: boolean;
  abha: Array<{ type: 'ABHA_ADDRESS' | 'ABHA_NUMBER'; value: string; verified: boolean }>;
  careContexts: Array<{ visitId: string; referenceNumber: string; display: string; hiTypes: string[]; state: 'PENDING' | 'LINKED' | 'FAILED'; linkedVia: string; linkedAt: string | null; error: string | null }>;
  consents: Array<{ consentId: string; status: string; hiTypes: string[]; hiuId: string | null; purposeCode: string | null; dateFrom: string; dateTo: string; dataEraseAt: string; transfers: Array<{ status: string; entries: number; createdAt: string }> }>;
  visits: Array<{ visitId: string; visitNumber: string; type: string; status: string; checkedInAt: string; department: string }>;
}

const HI_LABEL: Record<string, string> = { OPConsultation: 'Consultation', Prescription: 'Prescription', DiagnosticReport: 'Reports' };

/** The patient's ABHA and what this hospital shares through ABDM. Records leave only under the patient's consent. */
export function AbdmPanel({ hospital, patientId, active }: { hospital: Hospital; patientId: string; active: boolean }) {
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [recording, setRecording] = useState(false);
  const link = useAction();
  const can = new Set(hospital.permissions);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Summary>(`${base}/patients/${patientId}/abdm`).then(setS).catch(setError), [base, patientId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorBox error={error} />;
  if (!s) return <div className="card h-24 animate-pulse" />;
  const address = s.abha.find((a) => a.type === 'ABHA_ADDRESS');
  const number = s.abha.find((a) => a.type === 'ABHA_NUMBER');
  const byVisit = new Map(s.careContexts.map((c) => [c.visitId, c]));
  const mayLink = active && s.connected && can.has('patient.update') && Boolean(address);

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
        <div>
          <h3 className="font-semibold text-navy">ABHA and ABDM sharing</h3>
          <p className="text-xs text-muted">
            {address ? <>ABHA address <span className="font-mono">{address.value}</span>{address.verified ? <span className="ml-1 text-success">verified</span> : ' (not yet verified)'}</> : 'No ABHA address recorded'}
            {number ? <> · ABHA number <span className="font-mono">{number.value}</span></> : null}
            {s.connected ? '' : ' · ABDM is not connected for this deployment'}
          </p>
        </div>
        {active && can.has('patient.update') ? <button className="btn-secondary h-8" onClick={() => setRecording(true)}>{address ? 'Change ABHA' : 'Record ABHA'}</button> : null}
      </div>
      <ErrorBox error={link.error} />
      {s.visits.length === 0 ? <Empty title="No visits at this hospital yet" /> : (
        <table className="data">
          <thead><tr><th>Visit</th><th>Department</th><th>Shared as</th><th>ABDM</th><th /></tr></thead>
          <tbody>{s.visits.map((v) => {
            const cc = byVisit.get(v.visitId);
            return (
              <tr key={v.visitId}>
                <td><p className="font-mono text-xs">{v.visitNumber}</p><p className="text-xs text-muted">{fmtDateTime(v.checkedInAt)}</p></td>
                <td>{v.department}</td>
                <td className="text-xs">{cc ? cc.hiTypes.map((t) => HI_LABEL[t] ?? t).join(', ') : '—'}</td>
                <td>{cc ? <><StatusBadge status={cc.state} />{cc.error ? <p className="mt-1 text-xs text-critical">{cc.error}</p> : cc.state === 'LINKED' ? <p className="mt-1 text-xs text-muted">{cc.linkedVia === 'PATIENT_OTP' ? 'Linked by the patient' : 'Linked by staff'}</p> : null}</> : <span className="text-xs text-muted">Not linked</span>}</td>
                <td className="text-right">
                  {mayLink && cc?.state !== 'LINKED' && cc?.state !== 'PENDING' ? (
                    <button className="btn-ghost h-8" disabled={link.busy} onClick={() => void link.run(async () => { await api(`${base}/abdm/visits/${v.visitId}/link`, { method: 'POST' }); await load(); })}>Link to ABHA</button>
                  ) : null}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {s.consents.length ? (
        <div className="border-t border-line px-5 py-3">
          <h4 className="text-sm font-semibold text-navy">Consents received</h4>
          <ul className="mt-2 space-y-1 text-sm">{s.consents.map((c) => (
            <li key={c.consentId} className="flex flex-wrap items-center gap-2">
              <StatusBadge status={c.status} />
              <span>{c.hiuId ?? 'Unknown requester'}{c.purposeCode ? ` · ${titleCase(c.purposeCode)}` : ''}</span>
              <span className="text-xs text-muted">{c.hiTypes.map((t) => HI_LABEL[t] ?? t).join(', ')} · {c.dateFrom.slice(0, 10)} to {c.dateTo.slice(0, 10)} · {c.transfers.filter((t) => t.status === 'TRANSFERRED').length} transfer(s)</span>
            </li>
          ))}</ul>
        </div>
      ) : null}
      {recording ? <RecordAbha base={base} patientId={patientId} onClose={() => setRecording(false)} onSaved={(next) => { setRecording(false); setS(next); }} /> : null}
    </div>
  );
}

function RecordAbha({ base, patientId, onClose, onSaved }: { base: string; patientId: string; onClose: () => void; onSaved: (s: Summary) => void }) {
  const [f, setF] = useState({ abhaAddress: '', abhaNumber: '' });
  const { busy, error, run } = useAction();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const body = { ...(f.abhaAddress.trim() ? { abhaAddress: f.abhaAddress.trim() } : {}), ...(f.abhaNumber.trim() ? { abhaNumber: f.abhaNumber.trim() } : {}) };
      onSaved(await api<Summary>(`${base}/patients/${patientId}/abha`, { method: 'PUT', body }));
    });
  }
  return (
    <Modal title="Record the patient's ABHA" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <p className="text-sm text-muted">Copy it from the patient's ABHA card or app. It counts as verified once the patient confirms a link through ABDM.</p>
        <Field label="ABHA address" name="abhaAddress" value={f.abhaAddress} onChange={(e) => setF({ ...f, abhaAddress: e.target.value })} placeholder="name@abdm" autoFocus />
        <Field label="ABHA number (optional)" name="abhaNumber" value={f.abhaNumber} onChange={(e) => setF({ ...f, abhaNumber: e.target.value })} placeholder="12-3456-7890-1234" inputMode="numeric" />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || (!f.abhaAddress.trim() && !f.abhaNumber.trim())}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}
