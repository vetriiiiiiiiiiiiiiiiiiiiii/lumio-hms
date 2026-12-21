import { FEATURES } from '../../lib/features';
import { useCallback, useEffect, useState } from 'react';
import { useLiveRefresh } from '../../lib/live';
import { api } from '../../lib/api';
import type { Appointment, Doctor, Paged } from '../../lib/types';
import { age, Empty, ErrorBox, fmtDate, fmtTime, localDay, Modal, PageHeader, Select, StatusBadge, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';
import { BookAppointment } from './BookAppointment';
import { SlotPicker } from './SlotPicker';

type Tab = 'today' | 'upcoming' | 'waiting' | 'checked_in' | 'completed' | 'cancelled' | 'all';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'checked_in', label: 'Checked in' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];
interface Stats { date: string; total: number; byStatus: Record<string, number>; bySource: Record<string, number> }

export function Appointments({ hospital }: { hospital: Hospital }) {
  const [tab, setTab] = useState<Tab>('today');
  const [doctorId, setDoctorId] = useState('');
  const [source, setSource] = useState('');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paged<Appointment> | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [booking, setBooking] = useState<null | 'STAFF' | 'PHONE' | 'WALK_IN'>(null);
  const [acting, setActing] = useState<{ kind: 'cancel' | 'reschedule'; a: Appointment } | null>(null);
  const can = new Set(hospital.permissions);
  const base = `/hospitals/${hospital.hospitalId}`;

  const load = useCallback(() => {
    const q = new URLSearchParams({ tab, page: String(page), pageSize: '25' });
    if (doctorId) q.set('doctorStaffId', doctorId);
    if (source) q.set('source', source);
    if (date) q.set('date', date);
    api<Paged<Appointment>>(`${base}/appointments?${q}`).then((d) => { setData(d); setError(null); }).catch(setError);
    api<Stats>(`${base}/appointments/stats${date ? `?date=${date}` : ''}`).then(setStats).catch(() => undefined);
  }, [base, tab, doctorId, source, date, page]);
  useLiveRefresh(['appointments'], load);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { api<Doctor[]>(`${base}/doctors`).then(setDoctors).catch(() => undefined); }, [base]);
  useEffect(() => {
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => setPage(1), [tab, doctorId, source, date]);

  const act = useAction();
  const quick = (a: Appointment, path: string, body?: unknown) => act.run(async () => { await api(`${base}/appointments/${a.id}/${path}`, { body: body ?? {} }); load(); });

  const s = stats?.byStatus ?? {};
  return (
    <div className="max-w-6xl">
      <PageHeader title="Appointments" subtitle={`Live from the database${stats ? ` · ${stats.date === localDay() ? 'today' : stats.date}` : ''}. Refreshes every 30 seconds.`}
        actions={can.has('appointment.create') ? (<>
          <button className="btn-secondary" onClick={() => setBooking('PHONE')}>Phone booking</button>
          {can.has('appointment.checkin') ? <button className="btn-secondary" onClick={() => setBooking('WALK_IN')}>Walk-in</button> : null}
          <button className="btn-primary" onClick={() => setBooking('STAFF')}>New appointment</button>
        </>) : null} />

      {stats ? (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
          {[
            ['Booked', stats.total],
            ['Waiting', s.CHECKED_IN ?? 0],
            ['With doctor', s.IN_CONSULTATION ?? 0],
            ['Completed', s.COMPLETED ?? 0],
            ['Cancelled', s.CANCELLED ?? 0],
            ['No-show', s.NO_SHOW ?? 0],
          ].map(([label, n]) => (
            <div key={label} className="card px-4 py-3"><p className="text-xs uppercase tracking-wide text-muted">{label}</p><p className="text-2xl font-semibold text-navy">{n}</p></div>
          ))}
        </div>
      ) : null}

      <Tabs value={tab} onChange={setTab} tabs={TABS} />
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Select label="Doctor" name="f-doctor" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}><option value="">All doctors</option>{doctors.map((d) => <option key={d.staffId} value={d.staffId}>{d.fullName}</option>)}</Select>
        <Select label="Channel" name="f-source" value={source} onChange={(e) => setSource(e.target.value)}><option value="">All channels</option>{['WEB', 'PHONE', 'WALK_IN', 'STAFF', ...(FEATURES.voiceReceptionist ? ['AI_CALL'] : [])].map((x) => <option key={x} value={x}>{x === 'AI_CALL' ? 'AI call' : titleCase(x)}</option>)}</Select>
        <div><label className="field-label" htmlFor="f-date">Date</label><input id="f-date" type="date" className="field-input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        {date || doctorId || source ? <div className="flex items-end"><button className="btn-ghost" onClick={() => { setDate(''); setDoctorId(''); setSource(''); }}>Clear filters</button></div> : null}
      </div>
      <ErrorBox error={error ?? act.error} />
      <div className="card overflow-hidden">
        {data === null ? <div className="h-48 animate-pulse" /> : data.items.length === 0 ? <Empty title="No appointments" body="Nothing matches this tab and these filters." /> : (
          <table className="data">
            <thead><tr><th>Time</th><th>Patient</th><th>Doctor</th><th>Channel</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
            <tbody>
              {data.items.map((a) => (
                <tr key={a.id}>
                  <td className="whitespace-nowrap"><span className="font-medium">{fmtTime(a.startAt)}</span><span className="block text-xs text-muted">{fmtDate(a.startAt)}</span></td>
                  <td><span className="font-medium text-navy">{a.patient.fullName}</span><span className="block text-xs text-muted"><span className="font-mono">{a.patient.globalPatientId}</span> · {age(a.patient.dateOfBirth)} y · {a.appointmentNumber}</span></td>
                  <td>{a.doctor.fullName}<span className="block text-xs text-muted">{a.department.name}</span></td>
                  <td>{a.source === 'AI_CALL' ? 'AI call' : titleCase(a.source)}</td>
                  <td><StatusBadge status={a.status} />{a.visit ? <span className="ml-1.5 text-xs text-muted">Token {a.visit.tokenNumber}</span> : null}</td>
                  <td className="whitespace-nowrap text-right">
                    {a.status === 'CONFIRMED' && can.has('appointment.checkin') && localDay(new Date(a.startAt)) === localDay() ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => quick(a, 'check-in')}>Check in</button> : null}
                    {a.status === 'CONFIRMED' && can.has('appointment.update') ? <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setActing({ kind: 'reschedule', a })}>Reschedule</button> : null}
                    {['CONFIRMED', 'CHECKED_IN', 'PENDING'].includes(a.status) && can.has('appointment.cancel') ? <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setActing({ kind: 'cancel', a })}>Cancel</button> : null}
                    {a.status === 'CONFIRMED' && can.has('appointment.checkin') && new Date(a.startAt).getTime() < Date.now() ? <button className="btn-ghost h-8 px-2 text-xs" disabled={act.busy} onClick={() => quick(a, 'status', { status: 'NO_SHOW' })}>No-show</button> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > data.pageSize ? (
          <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm text-muted">
            <span>{(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total}</span>
            <span className="flex gap-2"><button className="btn-ghost h-8" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className="btn-ghost h-8" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</button></span>
          </div>
        ) : null}
      </div>
      {booking ? <BookAppointment hospital={hospital} defaultChannel={booking} onClose={() => setBooking(null)} onBooked={() => { setBooking(null); load(); }} /> : null}
      {acting?.kind === 'cancel' ? <CancelDialog hospital={hospital} a={acting.a} onClose={() => setActing(null)} onDone={() => { setActing(null); load(); }} /> : null}
      {acting?.kind === 'reschedule' ? <RescheduleDialog hospital={hospital} a={acting.a} onClose={() => setActing(null)} onDone={() => { setActing(null); load(); }} /> : null}
    </div>
  );
}

function CancelDialog({ hospital, a, onClose, onDone }: { hospital: Hospital; a: Appointment; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="Cancel appointment" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/hospitals/${hospital.hospitalId}/appointments/${a.id}/cancel`, { body: { reason } })) !== undefined) onDone(); }}>
        <p className="text-sm">{a.patient.fullName} with {a.doctor.fullName}, {fmtDate(a.startAt)} at {fmtTime(a.startAt)} ({a.appointmentNumber}). The slot becomes free for others.</p>
        <ErrorBox error={error} />
        <div><label className="field-label" htmlFor="cancel-reason">Reason</label><input id="cancel-reason" className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} autoFocus /></div>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Keep appointment</button><button className="btn-primary bg-critical hover:bg-critical/90" disabled={busy}>{busy ? 'Cancelling…' : 'Cancel appointment'}</button></div>
      </form>
    </Modal>
  );
}

function RescheduleDialog({ hospital, a, onClose, onDone }: { hospital: Hospital; a: Appointment; onClose: () => void; onDone: () => void }) {
  const [startAt, setStartAt] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="Reschedule appointment" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/hospitals/${hospital.hospitalId}/appointments/${a.id}/reschedule`, { body: { startAt, reason: reason || undefined } })) !== undefined) onDone(); }}>
        <p className="text-sm">Currently {fmtDate(a.startAt)} at {fmtTime(a.startAt)} with {a.doctor.fullName}. Choose a new slot with the same doctor.</p>
        <ErrorBox error={error} />
        <SlotPicker hospital={hospital} doctorStaffId={a.doctor.staffId} value={startAt} onChange={setStartAt} />
        <div><label className="field-label" htmlFor="rs-reason">Reason (optional)</label><input id="rs-reason" className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Close</button><button className="btn-primary" disabled={busy || !startAt}>{busy ? 'Moving…' : 'Move appointment'}</button></div>
      </form>
    </Modal>
  );
}
