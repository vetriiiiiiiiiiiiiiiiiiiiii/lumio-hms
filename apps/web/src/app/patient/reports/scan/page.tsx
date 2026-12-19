'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormError } from '@/components/form';
import { api, download } from '@/lib/api';
import { fmtLongDate, fmtTime } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

interface View {
  reportNumber: string;
  orderNumber: string;
  serviceName: string;
  performedAt: string | null;
  hospital: { name: string; addressLine1: string | null; city: string | null; state: string | null; phone: string | null };
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  doctor: string;
  underCorrection: boolean;
  report: { version: number; findings: string | null; impression: string | null; author: string; verifiedBy: string | null; verifiedAt: string | null; correctionReason: string | null };
  attachments: Array<{ id: string; fileName: string; contentType: string; sizeBytes: number }>;
}

export default function ScanReportPage() {
  return <Suspense fallback={null}><ScanReport /></Suspense>;
}

function ScanReport() {
  const id = useSearchParams().get('id');
  const { profile } = usePatient();
  const [r, setR] = useState<View | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (profile && id && /^[0-9a-f-]{36}$/i.test(id)) api<View>(`/patients/me/radiology-reports/${id}`).then(setR).catch(setError);
  }, [profile, id]);
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
      <div className="mb-4 flex justify-between print:hidden"><Link href="/patient/reports" className="btn-ghost">← My reports</Link>{r ? <button className="btn-primary" onClick={() => window.print()}>Print or save as PDF</button> : null}</div>
      <FormError error={error} />
      {!id ? <p className="text-sm text-muted">No report selected.</p> : !r ? (!error ? <div className="card h-64 animate-pulse" /> : null) : (
        <article className="card p-6 text-sm print:border-0 print:shadow-none">
          <header className="flex justify-between border-b-2 border-primary pb-2">
            <div><p className="text-lg font-bold text-navy">{r.hospital.name}</p><p className="text-xs text-muted">{[r.hospital.addressLine1, r.hospital.city, r.hospital.state].filter(Boolean).join(', ')}{r.hospital.phone ? ` · ${r.hospital.phone}` : ''}</p><p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Imaging report</p></div>
            <div className="text-right text-xs"><p className="font-mono font-semibold">{r.reportNumber}</p><p>Order {r.orderNumber}</p>{r.performedAt ? <p>{fmtLongDate(r.performedAt)}</p> : null}</div>
          </header>
          <p className="py-2 text-xs"><b>{r.patient.fullName}</b> · {r.patient.globalPatientId} · DOB {r.patient.dateOfBirth} · referred by {r.doctor}</p>
          {r.underCorrection ? <p className="my-2 rounded-md bg-warning/10 px-2 py-1 text-xs">The radiologist is updating this report; a corrected version may follow.</p> : null}
          <h2 className="mt-3 font-semibold text-navy">{r.serviceName}</h2>
          {r.report.findings ? <><p className="mt-3 text-xs font-semibold uppercase text-muted">Findings</p><p className="whitespace-pre-wrap">{r.report.findings}</p></> : null}
          <p className="mt-3 text-xs font-semibold uppercase text-muted">Impression</p>
          <p className="whitespace-pre-wrap font-medium">{r.report.impression}</p>
          {r.report.version > 1 && r.report.correctionReason ? <p className="mt-3 text-xs text-muted">Corrected report (version {r.report.version}): {r.report.correctionReason}</p> : null}
          <footer className="mt-8 text-right text-xs"><p>Reported by {r.report.author}</p>{r.report.verifiedBy ? <p className="font-semibold">Verified by {r.report.verifiedBy}{r.report.verifiedAt ? `, ${fmtLongDate(r.report.verifiedAt)} ${fmtTime(r.report.verifiedAt)}` : ''}</p> : null}</footer>
          {r.attachments.length ? (
            <div className="mt-6 border-t border-line pt-3 print:hidden">
              <p className="text-xs font-semibold uppercase text-muted">Files</p>
              <ul className="mt-1 space-y-1">{r.attachments.map((a) => (
                <li key={a.id}><button className="text-primary underline" onClick={() => download(`/patients/me/radiology-attachments/${a.id}/download`, a.fileName).catch(setError)}>{a.fileName}</button> <span className="text-xs text-muted">{Math.ceil(a.sizeBytes / 1024)} KB</span></li>
              ))}</ul>
              <p className="mt-1 text-xs text-muted">DICOM files need a medical image viewer; your doctor can help.</p>
            </div>
          ) : null}
          <p className="mt-6 text-[11px] text-muted">Please discuss this report with your doctor.</p>
        </article>
      )}
    </main>
  );
}
