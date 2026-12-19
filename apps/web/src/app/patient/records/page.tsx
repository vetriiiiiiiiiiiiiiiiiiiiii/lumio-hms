'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { fmtLongDate, fmtTime } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

interface Visit {
  id: string;
  visitNumber: string;
  date: string;
  hospital: { id: string; name: string };
  department: string;
  doctor: { fullName: string; specialization: string | null };
  consultation: null | { chiefComplaint: string | null; assessment: string | null; plan: string | null; followUpInstructions: string | null; version: number; diagnoses: Array<{ id: string; description: string; icdCode: string | null; isPrimary: boolean }> };
  summaryPending: boolean;
  prescriptions: Array<{ id: string; prescriptionNumber: string; status: string }>;
}
interface Rx { id: string; prescriptionNumber: string; status: string; finalizedAt: string; hospital: { name: string }; prescriber: { fullName: string }; items: Array<{ id: string; medicineName: string; strength: string | null; dose: string; frequency: string; durationDays: number | null }> }
interface Event { id: string; at: string; title: string; detail: string | null; hospital: { name: string } }
interface Summary { allergies: Array<{ id: string; allergen: string; severity: string }>; conditions: Array<{ id: string; description: string }> }

const RX_STATUS: Record<string, string> = { FINALIZED: 'Current', SUPERSEDED: 'Replaced by a newer version', CANCELLED: 'Cancelled by the doctor' };

export default function Records() {
  const { profile } = usePatient();
  const [tab, setTab] = useState<'visits' | 'prescriptions' | 'timeline'>('visits');
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [rx, setRx] = useState<Rx[] | null>(null);
  const [events, setEvents] = useState<Event[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!profile) return;
    api<Visit[]>('/patients/me/visits').then(setVisits).catch(setError);
    api<Rx[]>('/patients/me/prescriptions').then(setRx).catch(setError);
    api<{ events: Event[] }>('/patients/me/timeline').then((r) => setEvents(r.events)).catch(setError);
    api<Summary>('/patients/me/health-summary').then(setSummary).catch(setError);
  }, [profile]);

  return (
    <>
      <SiteHeader><span className="flex gap-2"><Link href="/patient/reports" className="btn-secondary">Lab & scan reports</Link><Link href="/patient" className="btn-secondary">Home</Link></span></SiteHeader>
      <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">My health records</h1>
        <p className="text-sm text-muted">Shown once your doctor has finished and released them. Ask the hospital if something looks wrong.</p>
        <div className="mt-4"><FormError error={error} /></div>
        {summary ? (
          <div className="card mt-4 flex flex-wrap gap-2 p-4 text-sm">
            <span className="font-medium text-navy">Allergies:</span>
            {summary.allergies.length ? summary.allergies.map((a) => <span key={a.id} className="badge bg-critical/10 text-critical">{a.allergen}</span>) : <span className="text-muted">none recorded</span>}
            {summary.conditions.length ? <><span className="ml-4 font-medium text-navy">Conditions:</span>{summary.conditions.map((c) => <span key={c.id} className="badge bg-canvas text-ink">{c.description}</span>)}</> : null}
          </div>
        ) : null}
        <div className="mt-6 flex gap-1 border-b border-line" role="tablist">
          {(['visits', 'prescriptions', 'timeline'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm capitalize ${tab === t ? 'border-primary font-medium text-primary' : 'border-transparent text-muted'}`}>{t === 'timeline' ? 'My journey' : t}</button>
          ))}
        </div>

        {tab === 'visits' ? (
          visits === null ? <div className="card mt-4 h-32 animate-pulse" /> : visits.length === 0 ? <p className="mt-6 text-sm text-muted">No visits yet.</p> : (
            <ul className="mt-4 space-y-3">{visits.map((v) => (
              <li key={v.id} className="card p-4">
                <div className="flex flex-wrap justify-between gap-2">
                  <div><p className="font-semibold text-navy">{fmtLongDate(v.date)}</p><p className="text-sm">{v.doctor.fullName}{v.doctor.specialization ? `, ${v.doctor.specialization}` : ''} · {v.department}</p><p className="text-xs text-muted">{v.hospital.name} · {v.visitNumber}</p></div>
                </div>
                {v.consultation ? (
                  <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                    {v.consultation.chiefComplaint ? <div><dt className="text-xs text-muted">Reason for visit</dt><dd>{v.consultation.chiefComplaint}</dd></div> : null}
                    {v.consultation.diagnoses.length ? <div><dt className="text-xs text-muted">Diagnosis</dt><dd>{v.consultation.diagnoses.map((d) => d.description).join(', ')}</dd></div> : null}
                    {v.consultation.assessment ? <div><dt className="text-xs text-muted">Doctor's assessment</dt><dd className="whitespace-pre-wrap">{v.consultation.assessment}</dd></div> : null}
                    {v.consultation.plan ? <div><dt className="text-xs text-muted">Plan</dt><dd className="whitespace-pre-wrap">{v.consultation.plan}</dd></div> : null}
                    {v.consultation.followUpInstructions ? <div className="sm:col-span-2 rounded-md bg-primary-subtle px-3 py-2"><dt className="text-xs text-primary">Instructions</dt><dd className="whitespace-pre-wrap">{v.consultation.followUpInstructions}</dd></div> : null}
                  </dl>
                ) : <p className="mt-2 text-sm text-muted">The visit summary is not available here yet.</p>}
                {v.prescriptions.length ? <p className="mt-2 text-sm">Prescriptions: {v.prescriptions.map((p) => <Link key={p.id} href={`/patient/records/prescription?id=${p.id}`} className="mr-2 font-mono text-primary underline">{p.prescriptionNumber}</Link>)}</p> : null}
              </li>
            ))}</ul>
          )
        ) : null}

        {tab === 'prescriptions' ? (
          rx === null ? <div className="card mt-4 h-32 animate-pulse" /> : rx.length === 0 ? <p className="mt-6 text-sm text-muted">No prescriptions yet.</p> : (
            <ul className="mt-4 space-y-3">{rx.map((p) => (
              <li key={p.id} className={`card p-4 ${p.status !== 'FINALIZED' ? 'opacity-70' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p><span className="font-mono font-semibold text-primary">{p.prescriptionNumber}</span> <span className="text-sm text-muted">· {fmtLongDate(p.finalizedAt)} · {p.prescriber.fullName} · {p.hospital.name}</span></p>
                  <span className="flex items-center gap-2"><span className={`badge ${p.status === 'FINALIZED' ? 'bg-success/10 text-success' : 'bg-canvas text-muted'}`}>{RX_STATUS[p.status] ?? p.status}</span><Link href={`/patient/records/prescription?id=${p.id}`} className="btn-secondary h-8 px-3 text-xs">View / print</Link></span>
                </div>
                <ul className="mt-2 list-disc pl-5 text-sm">{p.items.map((i) => <li key={i.id}>{i.medicineName} {i.strength} — {i.dose}, {i.frequency}{i.durationDays ? ` for ${i.durationDays} days` : ''}</li>)}</ul>
              </li>
            ))}</ul>
          )
        ) : null}

        {tab === 'timeline' ? (
          events === null ? <div className="card mt-4 h-32 animate-pulse" /> : events.length === 0 ? <p className="mt-6 text-sm text-muted">Nothing yet.</p> : (
            <ol className="relative ml-2 mt-6 border-l border-line">{events.map((e) => (
              <li key={e.id} className="mb-4 ml-4">
                <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full bg-primary" />
                <p className="text-xs text-muted">{fmtLongDate(e.at)}, {fmtTime(e.at)} · {e.hospital.name}</p>
                <p className="text-sm font-medium text-navy">{e.title}</p>
                {e.detail ? <p className="text-xs text-muted">{e.detail}</p> : null}
              </li>
            ))}</ol>
          )
        ) : null}
      </main>
    </>
  );
}
