'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { usePatient } from '@/lib/patient';

interface Stay {
  id: string; admissionNumber: string; status: string; hospital: string; department: string; doctor: string;
  admittedAt: string | null; dischargedAt: string | null; ward: string | null;
  dischargeSummary: { finalDiagnosis: string; courseInHospital: string; conditionAtDischarge: string; dischargeMedications: string | null; followUpInstructions: string | null; signedAt: string | null } | null;
}
const LABEL: Record<string, string> = { REQUESTED: 'Waiting for a bed', ADMITTED: 'Admitted', DISCHARGE_APPROVED: 'Going home soon', DISCHARGED: 'Discharged' };
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : '');

/** The patient's hospital stays. A discharge summary appears once the doctor has signed and released it. */
export default function StaysPage() {
  const { profile } = usePatient();
  const [rows, setRows] = useState<Stay[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { if (profile) api<Stay[]>('/patients/me/admissions').then(setRows).catch(setError); }, [profile]);
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">My hospital stays</h1>
        <div className="mt-4"><FormError error={error} /></div>
        {rows === null ? <div className="card mt-4 h-24 animate-pulse" /> : rows.length === 0 ? <p className="mt-6 text-sm text-muted">You have not been admitted to a hospital.</p> : (
          <ul className="mt-4 space-y-3">{rows.map((s) => (
            <li key={s.id} className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-navy">{s.hospital} · {s.department}</p>
                <span className="badge bg-canvas text-ink">{LABEL[s.status] ?? s.status}</span>
              </div>
              <p className="text-xs text-muted">{s.doctor} · <span className="font-mono">{s.admissionNumber}</span>{s.admittedAt ? ` · admitted ${when(s.admittedAt)}` : ''}{s.dischargedAt ? ` · discharged ${when(s.dischargedAt)}` : ''}{s.ward ? ` · ${s.ward}` : ''}</p>
              {s.dischargeSummary ? (
                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer font-medium text-primary">Discharge summary</summary>
                  <dl className="mt-2 space-y-2">
                    <div><dt className="text-xs text-muted">Diagnosis</dt><dd>{s.dischargeSummary.finalDiagnosis}</dd></div>
                    <div><dt className="text-xs text-muted">Treatment in hospital</dt><dd className="whitespace-pre-wrap">{s.dischargeSummary.courseInHospital}</dd></div>
                    <div><dt className="text-xs text-muted">Condition at discharge</dt><dd>{s.dischargeSummary.conditionAtDischarge}</dd></div>
                    {s.dischargeSummary.dischargeMedications ? <div><dt className="text-xs text-muted">Medicines to continue</dt><dd className="whitespace-pre-wrap">{s.dischargeSummary.dischargeMedications}</dd></div> : null}
                    {s.dischargeSummary.followUpInstructions ? <div><dt className="text-xs text-muted">Follow-up</dt><dd>{s.dischargeSummary.followUpInstructions}</dd></div> : null}
                    <p className="text-xs text-muted">Signed by your doctor on {when(s.dischargeSummary.signedAt)}.</p>
                  </dl>
                  <button className="btn-secondary mt-3 print:hidden" onClick={() => window.print()}>Print</button>
                </details>
              ) : s.status === 'DISCHARGED' ? <p className="mt-2 text-xs text-muted">Your discharge summary will appear here once your doctor releases it.</p> : null}
            </li>
          ))}</ul>
        )}
      </main>
    </>
  );
}
