import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, Tabs, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';
import { SlotPicker } from './SlotPicker';

interface FollowUp { id: string; status: string; recommendedDate: string; notes: string | null; patient: { id: string; globalPatientId: string; fullName: string }; doctor: { staffId: string; fullName: string }; appointment: { appointmentNumber: string; startAt: string } | null }

/** Follow-ups advised by doctors, for reception to book into the doctor's schedule. */
export function FollowUps({ hospital }: { hospital: Hospital }) {
  const [status, setStatus] = useState<'PLANNED' | 'BOOKED' | 'COMPLETED'>('PLANNED');
  const [rows, setRows] = useState<FollowUp[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [booking, setBooking] = useState<FollowUp | null>(null);
  const load = useCallback(() => api<FollowUp[]>(`/hospitals/${hospital.hospitalId}/follow-ups?status=${status}`).then(setRows).catch(setError), [hospital.hospitalId, status]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  const canBook = hospital.permissions.includes('appointment.create');
  return (
    <div className="max-w-5xl">
      <PageHeader title="Follow-ups" subtitle="Advised by doctors at the end of a consultation." />
      <Tabs value={status} onChange={setStatus} tabs={[{ id: 'PLANNED', label: 'To book' }, { id: 'BOOKED', label: 'Booked' }, { id: 'COMPLETED', label: 'Done' }]} />
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="Nothing here" /> : (
          <table className="data"><thead><tr><th>Due</th><th>Patient</th><th>Doctor</th><th>Notes</th><th /></tr></thead>
            <tbody>{rows.map((f) => (
              <tr key={f.id}>
                <td className={f.status === 'PLANNED' && f.recommendedDate < new Date().toISOString().slice(0, 10) ? 'font-semibold text-critical' : ''}>{f.recommendedDate}</td>
                <td><span className="font-medium text-navy">{f.patient.fullName}</span><span className="block font-mono text-xs text-muted">{f.patient.globalPatientId}</span></td>
                <td>{f.doctor.fullName}</td>
                <td className="text-sm">{f.notes ?? '—'}{f.appointment ? <span className="block text-xs text-muted">{f.appointment.appointmentNumber} · {fmtDateTime(f.appointment.startAt)}</span> : null}</td>
                <td className="text-right">{f.status === 'PLANNED' && canBook ? <button className="btn-primary h-8 px-3 text-xs" onClick={() => setBooking(f)}>Book</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {booking ? <BookFollowUp hospital={hospital} f={booking} onClose={() => setBooking(null)} onDone={() => { setBooking(null); void load(); }} /> : null}
    </div>
  );
}

function BookFollowUp({ hospital, f, onClose, onDone }: { hospital: Hospital; f: FollowUp; onClose: () => void; onDone: () => void }) {
  const [startAt, setStartAt] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Book follow-up — ${f.patient.fullName}`} onClose={onClose}>
      <ErrorBox error={error} />
      <p className="mb-3 text-sm text-muted">With {f.doctor.fullName}, advised for {f.recommendedDate}.</p>
      <SlotPicker hospital={hospital} doctorStaffId={f.doctor.staffId} value={startAt} onChange={setStartAt} />
      <div className="mt-4 flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !startAt} onClick={async () => { if ((await run(() => api(`/hospitals/${hospital.hospitalId}/follow-ups/${f.id}/book`, { body: { startAt } }))) !== undefined) onDone(); }}>Book</button></div>
    </Modal>
  );
}
