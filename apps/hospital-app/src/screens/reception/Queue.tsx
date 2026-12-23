import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveRefresh } from '../../lib/live';
import type { MeResponse } from '@lumio/types';
import { api } from '../../lib/api';
import type { Doctor } from '../../lib/types';
import { age, Empty, ErrorBox, fmtTime, PageHeader, Select, StageBadge, StatusBadge, titleCase, useAction, type Journey } from '../../components/ui';
import { RecordVitals } from '../doctor/Vitals';
import type { Hospital } from '../Workspace';

interface QueueItem {
  visitId: string;
  visitNumber: string;
  tokenNumber: number;
  queuePosition: number | null;
  journey: Journey | null;
  vitalsRecorded: boolean;
  visitStatus: string;
  checkedInAt: string;
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  doctor: { staffId: string; fullName: string };
  department: { id: string; name: string };
  appointment: { id: string; appointmentNumber: string; status: string; startAt: string; source: string } | null;
}

/** OPD queue by token. Doctors see their own queue first and can start/complete consultations. */
export function Queue({ hospital, me }: { hospital: Hospital; me: MeResponse }) {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorId, setDoctorId] = useState('');
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const canManage = hospital.permissions.includes('queue.manage');
  const canVitals = hospital.permissions.includes('nursing.observation.write') || hospital.permissions.includes('consultation.write');
  const [vitalsFor, setVitalsFor] = useState<QueueItem | null>(null);
  const myDoctor = useMemo(() => doctors.find((d) => d.userId === me.id), [doctors, me.id]);

  useEffect(() => { api<Doctor[]>(`${base}/doctors`).then(setDoctors).catch(() => undefined); }, [base]);
  useEffect(() => { if (myDoctor && !doctorId) setDoctorId(myDoctor.staffId); }, [myDoctor, doctorId]);

  const load = useCallback(() => api<{ items: QueueItem[] }>(`${base}/queue${doctorId ? `?doctorStaffId=${doctorId}` : ''}`).then((r) => { setItems(r.items); setError(null); }).catch(setError), [base, doctorId]);
  useLiveRefresh(['appointments', 'clinical', 'lab', 'radiology', 'pharmacy'], load);
  useEffect(() => { void load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, [load]);

  const act = useAction();
  const setStatus = (q: QueueItem, status: 'IN_CONSULTATION' | 'COMPLETED') => act.run(async () => { await api(`${base}/appointments/${q.appointment!.id}/status`, { body: { status } }); await load(); });
  const canRun = (q: QueueItem) => canManage || (myDoctor !== undefined && q.doctor.staffId === myDoctor.staffId);

  const waiting = items?.filter((i) => i.appointment?.status === 'CHECKED_IN') ?? [];
  const noVitals = waiting.filter((i) => !i.vitalsRecorded).length;
  const withDoctor = items?.filter((i) => i.appointment?.status === 'IN_CONSULTATION') ?? [];
  const done = items?.filter((i) => !['CHECKED_IN', 'IN_CONSULTATION'].includes(i.appointment?.status ?? '')) ?? [];

  return (
    <div className="max-w-5xl">
      <PageHeader title="OPD queue" subtitle="Today's checked-in patients in token order. Refreshes every 20 seconds." />
      <div className="mb-4 max-w-xs"><Select label="Doctor" name="q-doctor" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}><option value="">All doctors</option>{doctors.map((d) => <option key={d.staffId} value={d.staffId}>{d.fullName}</option>)}</Select></div>
      <ErrorBox error={error ?? act.error} />
      {items === null ? <div className="card h-40 animate-pulse" /> : items.length === 0 ? <div className="card"><Empty title="Nobody in the queue yet" body="Patients appear here when reception checks them in." /></div> : (
        <div className="space-y-4">
          {withDoctor.length ? <QueueTable title="With the doctor, or at lab / scan" rows={withDoctor} action={(q) => canRun(q) ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => setStatus(q, 'COMPLETED')}>Complete</button> : null} /> : null}
          <QueueTable title={`Waiting (${waiting.length})${noVitals ? ` · ${noVitals} need vitals` : ''}`} rows={waiting} action={(q) => (<span className="flex justify-end gap-1">
            {canVitals ? <button className={`${q.vitalsRecorded ? 'btn-ghost' : 'btn-secondary'} h-8 px-3 text-xs`} onClick={() => setVitalsFor(q)}>{q.vitalsRecorded ? 'Record again' : 'Record vitals'}</button> : null}
            {canRun(q) ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => setStatus(q, 'IN_CONSULTATION')}>Call in</button> : null}
          </span>)} empty="No one is waiting." />
          {done.length ? <QueueTable title="Seen today" rows={done} /> : null}
        </div>
      )}
      {vitalsFor ? <RecordVitals hospital={hospital} patientId={vitalsFor.patient.id} visitId={vitalsFor.visitId} patientName={vitalsFor.patient.fullName} onClose={() => setVitalsFor(null)} onSaved={() => { setVitalsFor(null); void load(); }} /> : null}
    </div>
  );
}

function QueueTable({ title, rows, action, empty }: { title: string; rows: QueueItem[]; action?: (q: QueueItem) => React.ReactNode; empty?: string }) {
  return (
    <div className="card overflow-hidden">
      <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">{title}</h2></div>
      {rows.length === 0 ? <p className="px-5 py-4 text-sm text-muted">{empty}</p> : (
        <table className="data">
          <thead><tr><th className="w-20">Token</th><th>Patient</th><th>Doctor</th><th>Arrived</th><th>Status</th>{action ? <th className="text-right" /> : null}</tr></thead>
          <tbody>{rows.map((q) => (
            <tr key={q.visitId}>
              <td><span className="text-xl font-bold text-primary">{q.tokenNumber}</span>{q.queuePosition ? <span className="block text-[11px] text-muted">#{q.queuePosition} in line</span> : null}</td>
              <td><span className="font-medium text-navy">{q.patient.fullName}</span><span className="block text-xs text-muted"><span className="font-mono">{q.patient.globalPatientId}</span> · {age(q.patient.dateOfBirth)} y{q.patient.gender ? ` · ${titleCase(q.patient.gender)}` : ''} · {q.visitNumber}</span></td>
              <td>{q.doctor.fullName}<span className="block text-xs text-muted">{q.department.name}</span></td>
              <td>{fmtTime(q.checkedInAt)}{q.appointment ? <span className="block text-xs text-muted">{q.appointment.source === 'WALK_IN' ? 'Walk-in' : `Booked ${fmtTime(q.appointment.startAt)}`}</span> : null}</td>
              <td>{q.journey && q.appointment?.status !== 'NO_SHOW' ? <><StageBadge journey={q.journey} />{q.journey.stage === 'WAITING' ? <span className={`mt-0.5 block text-xs ${q.vitalsRecorded ? 'text-success' : 'text-muted'}`}>{q.vitalsRecorded ? 'Vitals done' : 'Vitals first'}</span> : null}</> : q.appointment ? <StatusBadge status={q.appointment.status} /> : null}</td>
              {action ? <td className="text-right">{action(q)}</td> : null}
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}
