'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { SiteHeader } from '@/components/brand';
import { fieldErrors, FormError } from '@/components/form';
import { api } from '@/lib/api';
import { addDay, fmtLongDate, fmtTime, localDay, type MyAppointment, type PublicDoctor, type PublicSlot } from '@/lib/booking';
import { usePatient, type DirectoryHospital } from '@/lib/patient';
import type { PortalProfile } from '@lumio/types';
import { currentProfile, profileLabel, RELATIONSHIP_LABEL, setActiveProfile } from '@/lib/profile';

export default function BookPage() {
  return (
    <Suspense fallback={null}>
      <Booking />
    </Suspense>
  );
}

/** Hospital → department → doctor → date and time → review. Uses the same engine as reception. */
function Booking() {
  const params = useSearchParams();
  const rescheduleOf = params.get('reschedule');
  const { me, profile } = usePatient();
  const who = currentProfile(me?.profiles);
  const [hospitals, setHospitals] = useState<DirectoryHospital[] | null>(null);
  const [hospitalId, setHospitalId] = useState(params.get('hospital') ?? '');
  const [departmentId, setDepartmentId] = useState('');
  const [doctors, setDoctors] = useState<PublicDoctor[] | null>(null);
  const [doctorId, setDoctorId] = useState(params.get('doctor') ?? '');
  const [date, setDate] = useState(localDay());
  const [slots, setSlots] = useState<PublicSlot[] | null>(null);
  const [startAt, setStartAt] = useState<string | null>(null);
  const [hold, setHold] = useState<{ holdId: string; expiresAt: string } | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<MyAppointment | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    api<DirectoryHospital[]>('/directory/hospitals', { auth: false }).then((h) => {
      setHospitals(h);
      // Ignore a hospital or doctor in the link that is not listed.
      setHospitalId((cur) => (h.some((x) => x.id === cur) ? cur : h.length === 1 ? h[0]!.id : ''));
    }).catch(setError);
    // Run once on mount.
  }, []);

  const hospital = hospitals?.find((h) => h.id === hospitalId);
  const hospitalKnown = Boolean(hospital);
  useEffect(() => {
    if (!hospitalKnown) return;
    setDoctors(null);
    const q = departmentId ? `?departmentId=${departmentId}` : '';
    api<PublicDoctor[]>(`/directory/hospitals/${hospitalId}/doctors${q}`, { auth: false }).then((d) => {
      setDoctors(d);
      setDoctorId((cur) => (d.some((x) => x.staffId === cur) ? cur : ''));
    }).catch(setError);
  }, [hospitalKnown, hospitalId, departmentId]);

  const doctorKnown = Boolean(doctors?.some((d) => d.staffId === doctorId));
  useEffect(() => {
    if (!doctorKnown) return;
    setSlots(null);
    setStartAt(null);
    api<{ slots: PublicSlot[] }>(`/directory/hospitals/${hospitalId}/doctors/${doctorId}/slots?date=${date}`, { auth: false }).then((r) => setSlots(r.slots)).catch(setError);
  }, [doctorKnown, hospitalId, doctorId, date]);

  useEffect(() => {
    if (!hold) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hold]);

  const doctor = doctors?.find((d) => d.staffId === doctorId);
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => addDay(localDay(), i)), []);
  const secondsLeft = hold ? Math.max(0, Math.round((new Date(hold.expiresAt).getTime() - now) / 1000)) : 0;

  async function reserve(slot: string) {
    setError(null);
    setBusy(true);
    try {
      if (hold) await api(`/patients/me/appointment-holds/${hold.holdId}`, { method: 'DELETE' }).catch(() => undefined);
      const h = await api<{ holdId: string; expiresAt: string }>('/patients/me/appointment-holds', { body: { hospitalId, doctorStaffId: doctorId, startAt: slot, ...(rescheduleOf ? { rescheduleOf } : {}) } });
      setHold(h);
      setStartAt(slot);
      setNow(Date.now());
    } catch (e) {
      setError(e);
      setStartAt(null);
      api<{ slots: PublicSlot[] }>(`/directory/hospitals/${hospitalId}/doctors/${doctorId}/slots?date=${date}`, { auth: false }).then((r) => setSlots(r.slots)).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const reasonError = fieldErrors(error).reason;

  /** Switching who the booking is for starts over: a held time belongs to the person it was held for. */
  async function chooseWho(p: PortalProfile) {
    if (p.id === who?.id) return;
    if (hold) await api(`/patients/me/appointment-holds/${hold.holdId}`, { method: 'DELETE' }).catch(() => undefined);
    setActiveProfile(p.relationship === 'SELF' ? null : p.id);
    window.location.reload();
  }

  async function confirm() {
    if (!hold) return;
    setBusy(true);
    setError(null);
    try {
      const a = rescheduleOf
        ? await api<MyAppointment>(`/patients/me/appointments/${rescheduleOf}/reschedule`, { body: { holdId: hold.holdId } })
        : await api<MyAppointment>('/patients/me/appointments', { body: { holdId: hold.holdId, reason: reason || undefined } });
      setDone({ ...a, hospital: { id: hospitalId, name: hospital?.name ?? '' } });
    } catch (e) {
      setError(e);
      setHold(null);
      setStartAt(null);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Shell>
        <div className="card mx-auto max-w-lg p-6 text-center">
          <p className="text-sm text-muted">{rescheduleOf ? 'Appointment moved' : 'Appointment confirmed'}</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-primary">{done.appointmentNumber}</p>
          <p className="mt-4 font-medium text-navy">{done.doctor.fullName}</p>
          <p className="text-sm text-muted">{done.department.name} · {done.hospital.name}</p>
          <p className="mt-3 text-lg font-semibold text-navy">{fmtLongDate(done.startAt)}, {fmtTime(done.startAt)}</p>
          <p className="mt-4 text-sm text-muted">Please arrive 15 minutes early and show your patient ID {profile?.globalPatientId ? <span className="font-mono">{profile.globalPatientId}</span> : null} at reception.</p>
          <div className="mt-6 flex justify-center gap-2"><Link href="/patient/appointments" className="btn-primary">My appointments</Link><Link href="/patient" className="btn-secondary">Home</Link></div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight text-navy">{rescheduleOf ? 'Choose a new time' : 'Book an appointment'}</h1>
      <p className="mt-1 text-sm text-muted">Times are shown in India time (IST). For an emergency, call 108 or go to the nearest emergency department.</p>
      <div className="mt-4"><FormError error={error} /></div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {!rescheduleOf && me?.profiles && me.profiles.length > 1 ? (
            <section aria-labelledby="who">
              <h2 id="who" className="mb-2 font-semibold text-navy">Who is this appointment for?</h2>
              <div className="grid gap-2 sm:grid-cols-3">
                {me.profiles.map((p) => (
                  <button key={p.id} type="button" onClick={() => void chooseWho(p)} aria-pressed={who?.id === p.id}
                    className={`rounded-md border p-3 text-left text-sm ${who?.id === p.id ? 'border-primary bg-primary/5' : 'border-line bg-white hover:border-primary/50'}`}>
                    <b className="block text-navy">{p.fullName}</b>
                    <span className="text-xs text-muted">{RELATIONSHIP_LABEL[p.relationship]} · {p.globalPatientId}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {!rescheduleOf ? (
            <Step n={1} title="Hospital">
              {hospitals === null ? <div className="h-16 animate-pulse rounded-md bg-canvas" /> : (
                <div className="grid gap-2 sm:grid-cols-2">{hospitals.map((h) => (
                  <button key={h.id} onClick={() => { setHospitalId(h.id); setDepartmentId(''); setDoctorId(''); }} className={`rounded-lg border p-3 text-left ${h.id === hospitalId ? 'border-primary bg-primary-subtle' : 'border-line bg-surface hover:border-primary'}`}>
                    <span className="block font-medium text-navy">{h.name}</span><span className="text-sm text-muted">{[h.city, h.state].filter(Boolean).join(', ')}</span>
                  </button>
                ))}</div>
              )}
            </Step>
          ) : null}

          {hospital && !rescheduleOf ? (
            <Step n={2} title="Department">
              <div className="flex flex-wrap gap-2">
                <Chip active={!departmentId} onClick={() => { setDepartmentId(''); setDoctorId(''); }}>All</Chip>
                {hospital.departments.filter((d) => d.type === 'CLINICAL').map((d) => <Chip key={d.id} active={d.id === departmentId} onClick={() => { setDepartmentId(d.id); setDoctorId(''); }}>{d.name}</Chip>)}
              </div>
            </Step>
          ) : null}

          {hospital && !rescheduleOf ? (
            <Step n={3} title="Doctor">
              {doctors === null ? <div className="h-16 animate-pulse rounded-md bg-canvas" /> : doctors.length === 0 ? <p className="text-sm text-muted">No doctors are taking online appointments here yet. Please call the hospital{hospital.phone ? ` on ${hospital.phone}` : ''}.</p> : (
                <div className="grid gap-2 sm:grid-cols-2">{doctors.map((d) => (
                  <button key={d.staffId} onClick={() => setDoctorId(d.staffId)} className={`rounded-lg border p-3 text-left ${d.staffId === doctorId ? 'border-primary bg-primary-subtle' : 'border-line bg-surface hover:border-primary'}`}>
                    <span className="block font-medium text-navy">{d.fullName}</span>
                    <span className="block text-sm text-muted">{d.specialization}{d.qualifications ? ` · ${d.qualifications}` : ''}</span>
                    <span className="block text-xs text-muted">{d.departments.map((x) => x.name).join(', ')}{d.consultationFee ? ` · Consultation ₹${d.consultationFee}` : ''}</span>
                  </button>
                ))}</div>
              )}
            </Step>
          ) : null}

          {doctorKnown ? (
            <Step n={rescheduleOf ? 1 : 4} title="Date and time">
              <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
                {days.map((d) => {
                  const dt = new Date(`${d}T12:00:00Z`);
                  return (
                    <button key={d} onClick={() => setDate(d)} className={`min-w-16 rounded-md border px-2 py-2 text-center text-xs ${d === date ? 'border-primary bg-primary-subtle text-primary' : 'border-line bg-surface'}`}>
                      <span className="block">{dt.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</span>
                      <span className="block text-sm font-semibold">{dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
                    </button>
                  );
                })}
              </div>
              {slots === null ? <div className="h-24 animate-pulse rounded-md bg-canvas" /> : slots.filter((s) => s.status === 'AVAILABLE').length === 0 ? (
                <p className="text-sm text-muted">{slots.length ? 'All times on this day are taken. Try another day.' : 'The doctor has no OPD on this day.'}</p>
              ) : (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">{slots.filter((s) => s.status !== 'PAST').map((s) => (
                  <button key={s.startAt} disabled={s.status !== 'AVAILABLE' || busy} onClick={() => reserve(s.startAt)}
                    className={`rounded-md border px-2 py-2 text-sm ${startAt === s.startAt ? 'border-primary bg-primary text-white' : s.status === 'AVAILABLE' ? 'border-line bg-surface hover:border-primary' : 'cursor-not-allowed border-line bg-canvas text-muted line-through'}`}>
                    {fmtTime(s.startAt)}
                  </button>
                ))}</div>
              )}
            </Step>
          ) : null}
        </div>

        <aside className="card h-fit p-5 lg:sticky lg:top-6">
          <h2 className="font-semibold text-navy">Your appointment</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <Summary label="Patient" value={who ? profileLabel(who) : profile?.fullName} />
            <Summary label="Hospital" value={hospital?.name} />
            <Summary label="Doctor" value={doctor ? `${doctor.fullName} (${doctor.specialization})` : undefined} />
            <Summary label="When" value={startAt ? `${fmtLongDate(startAt)}, ${fmtTime(startAt)}` : undefined} />
          </dl>
          {hold && startAt ? (
            <>
              {!rescheduleOf ? (
                <div className="mt-4">
                  <label htmlFor="reason" className="field-label">What is the appointment for?</label>
                  <textarea id="reason" className={`field-input ${reasonError ? 'border-critical' : ''}`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="For example: fever for 3 days, follow-up after surgery" aria-invalid={Boolean(reasonError)} />
                  {reasonError ? <p className="mt-1 text-xs text-critical">{reasonError}</p> : <p className="mt-1 text-xs text-muted">Helps the doctor prepare. Required.</p>}
                </div>
              ) : null}
              <p className={`mt-3 text-xs ${secondsLeft < 60 ? 'text-critical' : 'text-muted'}`}>{secondsLeft > 0 ? `We're holding this time for you for ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}.` : 'Your hold has expired. Choose the time again.'}</p>
              <button className="btn-primary mt-3 w-full" disabled={busy || secondsLeft === 0 || (!rescheduleOf && reason.trim().length < 3)} onClick={confirm}>{busy ? 'Confirming…' : rescheduleOf ? 'Move my appointment' : 'Confirm appointment'}</button>
            </>
          ) : <p className="mt-4 text-sm text-muted">Choose a time to continue.</p>}
        </aside>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SiteHeader><Link href="/patient/appointments" className="btn-ghost">My appointments</Link><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8">{children}</main>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 font-semibold text-navy"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy text-xs text-white">{n}</span>{title}</h2>
      {children}
    </section>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} className={`rounded-full border px-3 py-1 text-sm ${active ? 'border-primary bg-primary-subtle text-primary' : 'border-line bg-surface'}`}>{children}</button>;
}

function Summary({ label, value }: { label: string; value?: string }) {
  return <div><dt className="text-xs text-muted">{label}</dt><dd className={value ? 'text-ink' : 'text-muted'}>{value ?? '—'}</dd></div>;
}
