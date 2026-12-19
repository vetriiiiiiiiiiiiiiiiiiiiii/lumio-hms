'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { fmtLongDate, fmtTime } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL';
interface View {
  reportNumber: string;
  orderNumber: string;
  orderedAt: string;
  hospital: { name: string; addressLine1: string | null; city: string | null; state: string | null; phone: string | null };
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  doctor: string;
  tests: Array<{ name: string; ready: boolean; version: number | null; underCorrection: boolean; collectedAt: string | null; sampleNumber: string | null; releasedAt: string | null; verifiedBy: string | null; results: Array<{ name: string; value: string; unit: string | null; referenceText: string | null; flag: Flag; comment: string | null }> }>;
}
const FLAG: Record<Flag, { mark: string; cls: string; label: string }> = {
  NORMAL: { mark: '', cls: '', label: '' },
  LOW: { mark: 'L', cls: 'font-semibold text-warning', label: 'Below range' },
  HIGH: { mark: 'H', cls: 'font-semibold text-warning', label: 'Above range' },
  ABNORMAL: { mark: '*', cls: 'font-semibold text-warning', label: 'Abnormal' },
  CRITICAL_LOW: { mark: 'LL', cls: 'font-bold text-critical', label: 'Critically low' },
  CRITICAL_HIGH: { mark: 'HH', cls: 'font-bold text-critical', label: 'Critically high' },
};
const at = (iso: string) => `${fmtLongDate(iso)}, ${fmtTime(iso)}`;

export default function LabReportPage() {
  return <Suspense fallback={null}><LabReport /></Suspense>;
}

function LabReport() {
  const id = useSearchParams().get('id');
  const { profile } = usePatient();
  const [r, setR] = useState<View | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (profile && id && /^[0-9a-f-]{36}$/i.test(id)) api<View>(`/patients/me/lab-reports/${id}`).then(setR).catch(setError);
  }, [profile, id]);
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
      <div className="mb-4 flex justify-between print:hidden"><Link href="/patient/reports" className="btn-ghost">← My reports</Link>{r ? <button className="btn-primary" onClick={() => window.print()}>Print or save as PDF</button> : null}</div>
      <FormError error={error} />
      {!id ? <p className="text-sm text-muted">No report selected.</p> : !r ? (!error ? <div className="card h-64 animate-pulse" /> : null) : (
        <article className="card p-6 text-sm print:border-0 print:shadow-none">
          <header className="flex justify-between border-b-2 border-primary pb-2">
            <div><p className="text-lg font-bold text-navy">{r.hospital.name}</p><p className="text-xs text-muted">{[r.hospital.addressLine1, r.hospital.city, r.hospital.state].filter(Boolean).join(', ')}{r.hospital.phone ? ` · ${r.hospital.phone}` : ''}</p><p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted">Laboratory report</p></div>
            <div className="text-right text-xs"><p className="font-mono font-semibold">{r.reportNumber}</p><p>Order {r.orderNumber}</p><p>{fmtLongDate(r.orderedAt)}</p></div>
          </header>
          <p className="py-2 text-xs"><b>{r.patient.fullName}</b> · {r.patient.globalPatientId} · DOB {r.patient.dateOfBirth}{r.patient.gender ? ` · ${r.patient.gender.toLowerCase()}` : ''} · referred by {r.doctor}</p>
          {r.tests.map((t) => (
            <section key={t.name} className="mt-4 break-inside-avoid">
              <p className="font-semibold text-navy">{t.name}</p>
              {!t.ready ? <p className="text-xs text-muted">Result not ready yet.</p> : (
                <>
                  {t.underCorrection ? <p className="my-1 rounded-md bg-warning/10 px-2 py-1 text-xs">The laboratory is reviewing this result; an updated version may follow.</p> : null}
                  <table className="mt-1 w-full text-left">
                    <thead><tr className="border-b border-line text-xs text-muted"><th className="py-1 font-medium">Test</th><th className="font-medium">Result</th><th className="font-medium">Unit</th><th className="font-medium">Usual range</th></tr></thead>
                    <tbody>{t.results.map((x) => (
                      <tr key={x.name} className="border-b border-line/60">
                        <td className="py-1">{x.name}{x.comment ? <span className="block text-xs text-muted">{x.comment}</span> : null}</td>
                        <td className={FLAG[x.flag].cls} title={FLAG[x.flag].label}>{x.value} {FLAG[x.flag].mark}</td>
                        <td className="text-muted">{x.unit ?? ''}</td>
                        <td className="text-muted">{x.referenceText ?? ''}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                  <p className="mt-1 text-xs text-muted">{t.sampleNumber ? `Sample ${t.sampleNumber}${t.collectedAt ? `, collected ${at(t.collectedAt)}` : ''} · ` : ''}Verified by {t.verifiedBy ?? 'the laboratory'}{t.releasedAt ? `, released ${at(t.releasedAt)}` : ''}{t.version && t.version > 1 ? ` · corrected report (version ${t.version})` : ''}</p>
                </>
              )}
            </section>
          ))}
          <p className="mt-6 text-[11px] text-muted">L/H: below/above the usual range; LL/HH: far outside it. Usual ranges are set by the laboratory and can differ by age and sex. A result outside the range is not a diagnosis — please discuss it with your doctor.</p>
        </article>
      )}
    </main>
  );
}
