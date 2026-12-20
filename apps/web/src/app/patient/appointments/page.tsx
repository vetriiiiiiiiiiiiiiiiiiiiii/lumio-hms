'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { fmtLongDate, fmtTime, STATUS_LABEL, type MyAppointment } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

export default function MyAppointments() {
  const { profile } = usePatient();
  const [data, setData] = useState<{ upcoming: MyAppointment[]; past: MyAppointment[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cancelling, setCancelling] = useState<MyAppointment | null>(null);
  const load = useCallback(() => api<{ upcoming: MyAppointment[]; past: MyAppointment[] }>('/patients/me/appointments').then(setData).catch(setError), []);
  useEffect(() => {
    if (profile) void load();
  }, [profile, load]);

  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h1 className="text-2xl font-semibold tracking-tight text-navy">My appointments</h1><p className="text-sm text-muted">At every Lumio hospital, booked online, by phone or at the desk.</p></div>
          <Link href="/patient/book" className="btn-primary">Book an appointment</Link>
        </div>
        <div className="mt-4"><FormError error={error} /></div>
        {data === null ? <div className="card mt-6 h-40 animate-pulse" /> : (
          <>
            <h2 className="mt-8 font-semibold text-navy">Upcoming</h2>
            {data.upcoming.length === 0 ? <div className="card mt-2 p-6 text-center text-sm text-muted">No upcoming appointments.</div> : (
              <ul className="mt-2 space-y-3">{data.upcoming.map((a) => (
                <li key={a.id} className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold text-navy">{fmtLongDate(a.startAt)}, {fmtTime(a.startAt)}</p>
                    <p className="text-sm">{a.doctor.fullName} · {a.department.name}</p>
                    <p className="text-sm text-muted">{a.hospital.name} · <span className="font-mono">{a.appointmentNumber}</span>{a.visit ? ` · Token ${a.visit.tokenNumber}` : ''}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="badge bg-primary-subtle text-primary">{STATUS_LABEL[a.status] ?? a.status}</span>
                    {a.status === 'CONFIRMED' ? <>
                      <Link className="btn-secondary" href={`/patient/book?reschedule=${a.id}&hospital=${a.hospital.id}&doctor=${a.doctor.staffId}`}>Change time</Link>
                      <button className="btn-ghost" onClick={() => setCancelling(a)}>Cancel</button>
                    </> : null}
                  </div>
                </li>
              ))}</ul>
            )}
            <h2 className="mt-8 font-semibold text-navy">Past and cancelled</h2>
            {data.past.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing yet.</p> : (
              <div className="card mt-2 overflow-hidden"><ul className="divide-y divide-line">{data.past.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <span><span className="font-medium text-navy">{fmtLongDate(a.startAt)}</span> · {a.doctor.fullName} · {a.hospital.name}</span>
                  <span className="badge bg-canvas text-muted">{STATUS_LABEL[a.status] ?? a.status}</span>
                </li>
              ))}</ul></div>
            )}
          </>
        )}
      </main>
      {cancelling ? <CancelModal a={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); void load(); }} /> : null}
    </>
  );
}

function CancelModal({ a, onClose, onDone }: { a: MyAppointment; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/patients/me/appointments/${a.id}/cancel`, { body: { reason } });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/40 p-4" role="dialog" aria-modal="true" aria-label="Cancel appointment">
      <form method="post" onSubmit={submit} className="card w-full max-w-md space-y-4 p-5">
        <h2 className="font-semibold text-navy">Cancel this appointment?</h2>
        <p className="text-sm">{a.doctor.fullName}, {fmtLongDate(a.startAt)} at {fmtTime(a.startAt)}. The time will be offered to other patients.</p>
        <FormError error={error} />
        <div><label htmlFor="why" className="field-label">Reason</label><input id="why" className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} autoFocus placeholder="e.g. Feeling better" /></div>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Keep it</button><button className="btn-primary" disabled={busy}>{busy ? 'Cancelling…' : 'Cancel appointment'}</button></div>
      </form>
    </div>
  );
}
