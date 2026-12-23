import { useCallback, useEffect, useState } from 'react';
import { useLiveRefresh } from '../../lib/live';
import { api } from '../../lib/api';
import type { Appointment, Paged, PatientSummary } from '../../lib/types';
import { age, Empty, ErrorBox, fmtTime, PageHeader, nextStop, titleCase, useAction, type Journey } from '../../components/ui';
import { rs } from '../../lib/pharmacy';
import type { Hospital } from '../Workspace';
import { BookAppointment } from './BookAppointment';
import { PatientSearch } from './PatientPicker';
import { RegisterPatient } from './RegisterPatient';

interface QueueItem {
  visitId: string;
  tokenNumber: number;
  journey: Journey | null;
  vitalsRecorded: boolean;
  patient: { fullName: string; globalPatientId: string };
  doctor: { fullName: string };
}
type Channel = 'PHONE' | 'STAFF' | 'WALK_IN';

/** Everything reception does in a day on one screen: find or register, book, check in, and see where each patient is. */
export function FrontDesk({ hospital }: { hospital: Hospital }) {
  const base = `/hospitals/${hospital.hospitalId}`;
  const can = (p: string) => hospital.permissions.includes(p);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [registering, setRegistering] = useState(false);
  const [booking, setBooking] = useState<Channel | null>(null);
  const [expected, setExpected] = useState<Appointment[] | null>(null);
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [due, setDue] = useState<Array<{ visitId: string; tokenNumber: number | null; patient: { fullName: string; globalPatientId: string }; doctor: string; due: number; journey: Journey | null }>>([]);
  const [error, setError] = useState<unknown>(null);
  const [checkedIn, setCheckedIn] = useState<Appointment | null>(null);
  const act = useAction();

  const seesBills = hospital.permissions.includes('billing.invoice.read');
  const load = useCallback(async () => {
    try {
      const [a, q, d] = await Promise.all([
        api<Paged<Appointment>>(`${base}/appointments?tab=today&page=1&pageSize=100`),
        api<{ items: QueueItem[] }>(`${base}/queue`),
        seesBills ? api<{ items: typeof due }>(`${base}/billing/due`) : { items: [] },
      ]);
      setExpected(a.items.filter((x) => x.status === 'CONFIRMED' || x.status === 'PENDING'));
      setQueue(q.items);
      setDue(d.items);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [base, seesBills]);
  useLiveRefresh(['appointments', 'clinical', 'lab', 'radiology', 'pharmacy', 'billing'], load);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [load]);

  const checkIn = (a: Appointment) => act.run(async () => { setCheckedIn(await api<Appointment>(`${base}/appointments/${a.id}/check-in`, { body: {} })); await load(); });
  const inHouse = queue?.filter((q) => q.journey && q.journey.stage !== 'DONE' && q.journey.stage !== 'CANCELLED') ?? [];
  const count = (...stages: Array<Journey['stage']>) => inHouse.filter((q) => stages.includes(q.journey!.stage)).length;
  const owes = (visitId: string) => due.find((d) => d.visitId === visitId)?.due ?? 0;
  // Care is finished but the bill is not: the last stop before the patient leaves.
  const toBilling = due.filter((d) => d.journey?.stage === 'DONE');
  const theirs = patient ? (expected ?? []).filter((a) => a.patient.id === patient.id) : [];

  return (
    <div className="max-w-6xl">
      <PageHeader title="Front desk" subtitle="Find or register the patient, then check in or book."
        actions={<>
          {can('patient.register') ? <button className="btn-secondary" onClick={() => setRegistering(true)}>New patient</button> : null}
          {can('appointment.create') ? <button className="btn-secondary" onClick={() => { setPatient(null); setBooking('PHONE'); }}>Phone booking</button> : null}
        </>} />
      <ErrorBox error={error ?? act.error} />
      {checkedIn ? (
        <div className="mb-4 flex items-center justify-between rounded-md bg-primary-subtle px-4 py-3 text-sm text-primary" role="status">
          <span><b>{checkedIn.patient.fullName}</b> is checked in for {checkedIn.doctor.fullName}. Token <b className="text-lg">{checkedIn.visit?.tokenNumber}</b></span>
          <button className="btn-ghost h-8" onClick={() => setCheckedIn(null)}>Close</button>
        </div>
      ) : null}

      <div className="card mb-4 p-4">
        {patient ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-semibold text-navy">{patient.fullName} <span className="font-mono text-sm text-primary">{patient.globalPatientId}</span></p>
                <p className="text-sm text-muted">{age(patient.dateOfBirth)} years{patient.gender ? ` · ${titleCase(patient.gender)}` : ''}{patient.phone ? ` · ${patient.phone}` : ''}</p>
              </div>
              <span className="flex flex-wrap gap-2">
                {can('appointment.checkin') && can('appointment.create') ? <button className="btn-primary" onClick={() => setBooking('WALK_IN')}>See a doctor now</button> : null}
                {can('appointment.create') ? <button className="btn-secondary" onClick={() => setBooking('STAFF')}>Book for later</button> : null}
                <button className="btn-ghost" onClick={() => setPatient(null)}>Another patient</button>
              </span>
            </div>
            {theirs.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-md bg-canvas px-3 py-2 text-sm">
                <span>Booked today at <b>{fmtTime(a.startAt)}</b> with {a.doctor.fullName}</span>
                {can('appointment.checkin') ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => checkIn(a)}>Check in</button> : null}
              </div>
            ))}
          </div>
        ) : <PatientSearch hospital={hospital} onPick={setPatient} autoFocus placeholder="Mobile number, patient ID, name or email" />}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        {([['Expected', expected?.length ?? 0], ['Waiting', count('WAITING')], ['With doctor', count('WITH_DOCTOR', 'RESULTS_READY')], ['At lab / scan', count('AT_TESTS')], ['At pharmacy', count('AT_PHARMACY', 'MEDICINES_READY')]] as const).map(([label, n]) => (
          <div key={label} className="card px-4 py-3"><p className="text-xs uppercase tracking-wide text-muted">{label}</p><p className="text-2xl font-semibold text-navy">{n}</p></div>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-5 py-3 font-semibold text-navy">Expected today</h2>
          {expected === null ? <div className="h-32 animate-pulse" /> : expected.length === 0 ? <Empty title="No one else is booked today" /> : (
            <table className="data"><thead><tr><th>Time</th><th>Patient</th><th>Doctor</th><th /></tr></thead>
              <tbody>{expected.map((a) => (
                <tr key={a.id}>
                  <td className="font-medium">{fmtTime(a.startAt)}</td>
                  <td><span className="font-medium text-navy">{a.patient.fullName}</span><span className="block font-mono text-xs text-muted">{a.patient.globalPatientId}</span></td>
                  <td>{a.doctor.fullName}</td>
                  <td className="text-right">{can('appointment.checkin') ? <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy} onClick={() => checkIn(a)}>Check in</button> : null}</td>
                </tr>
              ))}</tbody></table>
          )}
        </section>
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-5 py-3 font-semibold text-navy">In the hospital now</h2>
          {queue === null ? <div className="h-32 animate-pulse" /> : inHouse.length === 0 ? <Empty title="No patients checked in" /> : (
            <table className="data"><thead><tr><th>Token</th><th>Patient</th><th>Doctor</th><th>Send to</th></tr></thead>
              <tbody>{inHouse.map((q) => (
                <tr key={q.visitId}>
                  <td className="text-xl font-bold text-primary">{q.tokenNumber}</td>
                  <td><span className="font-medium text-navy">{q.patient.fullName}</span><span className="block font-mono text-xs text-muted">{q.patient.globalPatientId}</span></td>
                  <td>{q.doctor.fullName}</td>
                  <td><b className="font-medium text-navy">{nextStop(q.journey!, q.vitalsRecorded)}</b>{owes(q.visitId) > 0 ? <span className="block text-xs text-muted">To pay: {rs(owes(q.visitId))}</span> : null}</td>
                </tr>
              ))}</tbody></table>
          )}
          {toBilling.length ? (
            <>
              <h3 className="border-y border-line bg-canvas px-5 py-2 text-sm font-semibold text-navy">Finished: send to billing ({toBilling.length})</h3>
              <ul className="divide-y divide-line">{toBilling.map((d) => (
                <li key={d.visitId} className="flex items-center justify-between px-5 py-2 text-sm"><span><b className="text-primary">{d.tokenNumber}</b> · {d.patient.fullName} <span className="font-mono text-xs text-muted">{d.patient.globalPatientId}</span></span><b>{rs(d.due)}</b></li>
              ))}</ul>
            </>
          ) : null}
        </section>
      </div>

      {registering ? <RegisterPatient hospital={hospital} onClose={() => setRegistering(false)} onRegistered={(p) => { setRegistering(false); setPatient(p); }} /> : null}
      {booking ? <BookAppointment hospital={hospital} patient={patient ?? undefined} defaultChannel={booking} onClose={() => setBooking(null)} onBooked={() => { setBooking(null); setPatient(null); void load(); }} /> : null}
    </div>
  );
}
