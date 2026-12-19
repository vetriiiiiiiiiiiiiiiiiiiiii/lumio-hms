'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { fmtLongDate } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

interface LabRow { id: string; reportNumber: string; orderNumber: string; orderedAt: string; releasedAt: string | null; hospital: { name: string }; doctor: string; tests: Array<{ name: string; ready: boolean }>; complete: boolean; outsideRange: number }
interface ScanRow { id: string; reportNumber: string; serviceName: string; performedAt: string | null; hospital: { name: string }; doctor: string; underCorrection: boolean }

/** Lab and scan reports the hospital has verified and released. Nothing unverified is ever shown here. */
export default function ReportsPage() {
  const { profile } = usePatient();
  const [lab, setLab] = useState<LabRow[] | null>(null);
  const [scans, setScans] = useState<ScanRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!profile) return;
    api<LabRow[]>('/patients/me/lab-reports').then(setLab).catch(setError);
    api<ScanRow[]>('/patients/me/radiology-reports').then(setScans).catch(setError);
  }, [profile]);
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">My reports</h1>
        <p className="text-sm text-muted">Lab and scan reports appear here once a specialist has verified them. Discuss results with your doctor.</p>
        <div className="mt-4"><FormError error={error} /></div>
        <h2 className="mt-6 text-base font-semibold text-navy">Lab reports</h2>
        {lab === null ? <div className="card mt-2 h-24 animate-pulse" /> : lab.length === 0 ? <p className="mt-2 text-sm text-muted">No lab reports yet.</p> : (
          <ul className="mt-2 space-y-2">{lab.map((r) => (
            <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-navy">{r.tests.map((t) => t.name).join(', ')}</p>
                <p className="text-xs text-muted">{fmtLongDate(r.orderedAt)} · {r.hospital.name} · {r.doctor} · <span className="font-mono">{r.reportNumber}</span></p>
                <p className="mt-1 flex flex-wrap gap-1 text-xs">
                  {!r.complete ? <span className="badge bg-canvas text-muted">Some results still pending</span> : null}
                  {r.outsideRange ? <span className="badge bg-warning/15 text-ink">{r.outsideRange} outside the usual range</span> : null}
                </p>
              </div>
              <Link href={`/patient/reports/lab?id=${r.id}`} className="btn-secondary h-9 px-3 text-sm">View / print</Link>
            </li>
          ))}</ul>
        )}
        <h2 className="mt-8 text-base font-semibold text-navy">Scan reports</h2>
        {scans === null ? <div className="card mt-2 h-24 animate-pulse" /> : scans.length === 0 ? <p className="mt-2 text-sm text-muted">No scan reports yet.</p> : (
          <ul className="mt-2 space-y-2">{scans.map((r) => (
            <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-navy">{r.serviceName}</p>
                <p className="text-xs text-muted">{r.performedAt ? fmtLongDate(r.performedAt) : ''} · {r.hospital.name} · {r.doctor} · <span className="font-mono">{r.reportNumber}</span></p>
                {r.underCorrection ? <p className="mt-1 text-xs"><span className="badge bg-warning/15 text-ink">Being updated by the radiologist</span></p> : null}
              </div>
              <Link href={`/patient/reports/scan?id=${r.id}`} className="btn-secondary h-9 px-3 text-sm">View / print</Link>
            </li>
          ))}</ul>
        )}
      </main>
    </>
  );
}
