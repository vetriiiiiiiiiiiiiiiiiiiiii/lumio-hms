import { useState } from 'react';
import { api } from '../../lib/api';
import type { Vital } from '../../lib/clinical';
import { ErrorBox, fieldErrors, Field, fmtDateTime, Modal, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

const FIELDS: Array<[keyof Vital & string, string, string]> = [
  ['temperatureC', 'Temp (°C)', '0.1'],
  ['pulseBpm', 'Pulse (/min)', '1'],
  ['respiratoryRate', 'Resp. rate (/min)', '1'],
  ['systolicMmHg', 'BP systolic', '1'],
  ['diastolicMmHg', 'BP diastolic', '1'],
  ['spo2Percent', 'SpO₂ (%)', '1'],
  ['weightKg', 'Weight (kg)', '0.1'],
  ['heightCm', 'Height (cm)', '0.1'],
  ['bloodGlucoseMgDl', 'Glucose (mg/dL)', '1'],
  ['painScore', 'Pain (0–10)', '1'],
];

export function RecordVitals({ hospital, patientId, visitId, patientName, onClose, onSaved }: { hospital: Hospital; patientId: string; visitId?: string; patientName: string; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const errs = fieldErrors(error);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = { visitId };
    for (const [k] of FIELDS) if (v[k]) body[k] = Number(v[k]);
    if (v.notes) body.notes = v.notes;
    if ((await run(() => api(`/hospitals/${hospital.hospitalId}/patients/${patientId}/vitals`, { body }))) !== undefined) onSaved();
  }
  return (
    <Modal title={`Vitals — ${patientName}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {FIELDS.map(([k, label, step]) => (
            <Field key={k} label={label} name={k} type="number" step={step} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} error={errs[k]} />
          ))}
        </div>
        <Field label="Notes (optional)" name="notes" value={v.notes ?? ''} onChange={(e) => setV({ ...v, notes: e.target.value })} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save vitals'}</button></div>
      </form>
    </Modal>
  );
}

export function VitalsTable({ vitals, onMarkError }: { vitals: Vital[]; onMarkError?: (v: Vital) => void }) {
  if (vitals.length === 0) return <p className="px-4 py-3 text-sm text-muted">No vitals recorded for this visit.</p>;
  return (
    <table className="data">
      <thead><tr><th>Time</th><th>BP</th><th>Pulse</th><th>Temp</th><th>SpO₂</th><th>RR</th><th>Wt / BMI</th><th>Glucose</th><th>Pain</th>{onMarkError ? <th /> : null}</tr></thead>
      <tbody>{vitals.map((x) => (
        <tr key={x.id} className={x.enteredInError ? 'text-muted line-through' : ''} title={x.enteredInError ? `Entered in error: ${x.errorReason}` : x.recordedBy ?? ''}>
          <td className="whitespace-nowrap text-xs">{fmtDateTime(x.recordedAt)}</td>
          <td>{x.systolicMmHg ? `${x.systolicMmHg}/${x.diastolicMmHg}` : '—'}</td>
          <td>{x.pulseBpm ?? '—'}</td>
          <td>{x.temperatureC ?? '—'}</td>
          <td>{x.spo2Percent ?? '—'}</td>
          <td>{x.respiratoryRate ?? '—'}</td>
          <td>{x.weightKg ? `${x.weightKg}${x.bmi ? ` / ${x.bmi}` : ''}` : '—'}</td>
          <td>{x.bloodGlucoseMgDl ?? '—'}</td>
          <td>{x.painScore ?? '—'}</td>
          {onMarkError ? <td className="text-right">{!x.enteredInError ? <button className="btn-ghost h-7 px-2 text-xs" onClick={() => onMarkError(x)}>Entered in error</button> : null}</td> : null}
        </tr>
      ))}</tbody>
    </table>
  );
}
