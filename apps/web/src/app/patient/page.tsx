'use client';

import { useEffect, useState } from 'react';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import Link from 'next/link';
import { api } from '@/lib/api';
import { fmtLongDate, fmtTime, type MyAppointment } from '@/lib/booking';
import { signOut, usePatient, type DirectoryHospital } from '@/lib/patient';

const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });


const ACTIONS: Array<[href: string, title: string, text: string, main?: boolean]> = [
  ['/patient/book', 'Book a doctor', 'Choose a doctor and time', true],
  ['/patient/appointments', 'My appointments', 'See, change or cancel'],
  ['/patient/reports', 'Test reports', 'Lab and scan results'],
  ['/patient/records', 'Visits & prescriptions', 'What the doctor wrote'],
  ['/patient/medicines', 'Medicines', 'Pharmacy token and status'],
  ['/patient/bills', 'Bills & payments', 'Bills and receipts'],
  ['/patient/family', 'Family', 'Add or choose a person'],
  ['/patient/health', 'Health details', 'Allergies, illnesses, contacts'],
];

export default function PatientDashboard() {
  const { me, profile, error } = usePatient();
  const [hospitals, setHospitals] = useState<DirectoryHospital[] | null>(null);
  const [resend, setResend] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [upcoming, setUpcoming] = useState<MyAppointment[] | null>(null);

  const [unread, setUnread] = useState(0);
  const [answered, setAnswered] = useState(true);
  useEffect(() => {
    if (profile) api<{ profile: unknown }>('/patients/me/health-profile').then((r) => setAnswered(r.profile !== null)).catch(() => undefined);
  }, [profile]);
  useEffect(() => {
    if (profile) api<{ unread: number }>('/patients/me/notifications?limit=1').then((r) => setUnread(r.unread)).catch(() => undefined);
  }, [profile]);
  useEffect(() => {
    if (profile) api<{ upcoming: MyAppointment[] }>('/patients/me/appointments').then((r) => setUpcoming(r.upcoming)).catch(() => setUpcoming([]));
  }, [profile]);

  useEffect(() => {
    api<DirectoryHospital[]>('/directory/hospitals', { auth: false }).then(setHospitals).catch(() => setHospitals([]));
  }, []);

  async function resendVerification() {
    setResend('sending');
    try {
      const r = await api<{ sent: boolean }>('/auth/verify-email/resend', { method: 'POST' });
      setResend(r.sent ? 'sent' : 'failed');
    } catch {
      setResend('failed');
    }
  }

  const phone = profile?.contacts.find((c) => c.type === 'PHONE' && c.isPrimary);
  const email = profile?.contacts.find((c) => c.type === 'EMAIL' && c.isPrimary);

  return (
    <>
      <SiteHeader>
        {me ? <span className="hidden text-sm text-muted sm:inline">{me.fullName}</span> : null}
        <Link href="/patient/notifications" className="btn-ghost" aria-label={`Notifications, ${unread} unread`}>Notifications{unread > 0 ? <span className="ml-1 rounded-full bg-primary px-1.5 text-xs text-white">{unread}</span> : null}</Link>
        <button className="btn-secondary" onClick={() => signOut()}>Sign out</button>
      </SiteHeader>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8">
        <FormError error={error} />
        {!profile || !me ? (
          !error && <DashboardSkeleton />
        ) : (
          <div className="space-y-6">
            {!me.emailVerified ? (
              <div className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-navy">Please verify your email address. We use it for appointment and report notifications.</p>
                <button className="btn-secondary shrink-0" disabled={resend === 'sending' || resend === 'sent'} onClick={resendVerification}>
                  {resend === 'sent' ? 'Link sent' : resend === 'failed' ? 'Try again' : resend === 'sending' ? 'Sending…' : 'Resend link'}
                </button>
              </div>
            ) : null}

            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-navy">Hello, {me.fullName.split(' ')[0]}</h1>
              <p className="mt-1 text-sm text-muted">{profile.fullName === me.fullName ? 'What would you like to do?' : `You are looking at ${profile.fullName}’s records.`}</p>
            </div>

            {!answered ? (
              <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary-subtle p-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-navy"><b>Tell the doctor about {profile.fullName === me.fullName ? 'your' : `${profile.fullName.split(' ')[0]}’s`} health.</b> Allergies, medicines and past illnesses. Takes about 2 minutes.</p>
                <Link href="/patient/health" className="btn-primary shrink-0">Answer now</Link>
              </div>
            ) : null}

            <nav aria-label="Main actions" className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {ACTIONS.map(([href, title, text, main]) => (
                <Link key={href} href={href} className={`flex min-h-24 flex-col justify-center rounded-lg border p-4 transition-colors ${main ? 'border-primary bg-primary text-white hover:bg-primary-hover' : 'border-line bg-surface hover:border-primary'}`}>
                  <span className={`text-base font-semibold ${main ? '' : 'text-navy'}`}>{title}</span>
                  <span className={`mt-0.5 text-xs ${main ? 'text-white/90' : 'text-muted'}`}>{text}</span>
                </Link>
              ))}
            </nav>

            <div className="grid gap-6 lg:grid-cols-3">
              <section className="card overflow-hidden lg:col-span-1">
                <div className="bg-navy px-5 py-4 text-white">
                  <p className="text-xs uppercase tracking-wide text-white/70">Lumio patient ID</p>
                  <p className="mt-1 font-mono text-xl font-semibold">{profile.globalPatientId}</p>
                </div>
                <dl className="divide-y divide-line text-sm">
                  <Row label="Name" value={profile.fullName} />
                  <Row label="Date of birth" value={dateFmt.format(new Date(profile.dateOfBirth))} />
                  <Row label="Mobile" value={phone?.value ?? '—'} />
                  <Row label="Email" value={email?.value ?? '—'} badge={email?.verifiedAt ? 'Verified' : 'Not verified'} ok={Boolean(email?.verifiedAt)} />
                  <Row label="Member since" value={dateFmt.format(new Date(profile.createdAt))} />
                </dl>
                <p className="border-t border-line px-5 py-3 text-xs text-muted">Show this ID at reception in any Lumio hospital.</p>
              </section>

              <section className="lg:col-span-2">
                <div className="card p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-navy">Next appointments</h2>
                    <Link href="/patient/appointments" className="btn-ghost">View all</Link>
                  </div>
                  {upcoming === null ? <div className="mt-3 h-12 animate-pulse rounded bg-canvas" /> : upcoming.length === 0 ? <p className="mt-2 text-sm text-muted">No upcoming appointments.</p> : (
                    <ul className="mt-3 divide-y divide-line">{upcoming.slice(0, 3).map((a) => (
                      <li key={a.id} className="py-2 text-sm"><span className="font-medium text-navy">{fmtLongDate(a.startAt)}, {fmtTime(a.startAt)}</span><span className="block text-muted">{a.doctor.fullName} · {a.department.name} · {a.hospital.name} · <span className="font-mono">{a.appointmentNumber}</span></span></li>
                    ))}</ul>
                  )}
                </div>
                <p className="mt-3 flex flex-wrap gap-2"><Link href="/patient/documents" className="btn-secondary">All documents (PDF)</Link><Link href="/patient/stays" className="btn-secondary">Hospital stays</Link></p>
              </section>
            </div>

            <section>
              <h2 className="text-base font-semibold text-navy">Our hospitals</h2>
              <p className="text-sm text-muted">Your patient ID works at every hospital below.</p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                {hospitals === null ? (
                  <div className="card h-28 animate-pulse" />
                ) : hospitals.length === 0 ? (
                  <p className="text-sm text-muted">No hospitals are listed yet.</p>
                ) : (
                  hospitals.map((h) => (
                    <article key={h.id} className="card p-4">
                      <h3 className="font-semibold text-navy">{h.name}</h3>
                      <p className="text-sm text-muted">{[h.addressLine1, h.city, h.state].filter(Boolean).join(', ') || 'Address not listed'}</p>
                      {h.phone ? <a href={`tel:${h.phone}`} className="mt-1 inline-block text-sm text-primary">{h.phone}</a> : null}
                      {h.departments.length ? (
                        <ul className="mt-3 flex flex-wrap gap-1.5">
                          {h.departments.map((d) => (
                            <li key={d.id} className="badge bg-primary-subtle text-primary">{d.name}</li>
                          ))}
                        </ul>
                      ) : null}
                    </article>
                  ))
                )}
              </div>
            </section>

            <section className="card p-5">
              <h2 className="text-base font-semibold text-navy">Privacy & consent</h2>
              <ul className="mt-2 space-y-1 text-sm">
                {profile.consents.map((c) => (
                  <li key={c.id} className="flex items-center justify-between">
                    <span className="text-ink">{c.type === 'REGISTRATION_TERMS' ? 'Terms of use & privacy notice' : c.type} <span className="text-muted">(v{c.version})</span></span>
                    <span className={`badge ${c.status === 'GRANTED' ? 'bg-success/10 text-success' : 'bg-canvas text-muted'}`}>
                      {c.status === 'GRANTED' ? `Accepted ${dateFmt.format(new Date(c.grantedAt))}` : 'Withdrawn'}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
                <button className="btn-secondary" onClick={() => signOut(true)}>Sign out on all devices</button>
              </div>
            </section>
          </div>
        )}
      </main>
    </>
  );
}

function Row({ label, value, badge, ok }: { label: string; value: string; badge?: string; ok?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-2.5">
      <dt className="text-muted">{label}</dt>
      <dd className="flex items-center gap-2 text-right text-ink">
        <span className="break-all">{value}</span>
        {badge ? <span className={`badge ${ok ? 'bg-success/10 text-success' : 'bg-warning/15 text-warning'}`}>{badge}</span> : null}
      </dd>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-3" aria-busy="true" aria-label="Loading">
      <div className="card h-72 animate-pulse" />
      <div className="card h-72 animate-pulse lg:col-span-2" />
    </div>
  );
}
