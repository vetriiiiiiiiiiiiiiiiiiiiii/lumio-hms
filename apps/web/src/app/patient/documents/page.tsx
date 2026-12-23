'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api, download } from '@/lib/api';
import { usePatient } from '@/lib/patient';

type Kind = 'PRESCRIPTION' | 'LAB_REPORT' | 'RADIOLOGY_REPORT' | 'INVOICE' | 'PAYMENT_RECEIPT' | 'DISCHARGE_SUMMARY' | 'CONSULTATION_SUMMARY';
interface Doc { id: string; kind: Kind; title: string; number: string; version: number; status: 'CURRENT' | 'SUPERSEDED' | 'CANCELLED'; fileName: string; sizeBytes: number; generatedAt: string; hospital: { id: string; name: string } }

const KIND: Record<Kind, string> = { CONSULTATION_SUMMARY: 'Visit summaries', PRESCRIPTION: 'Prescriptions', LAB_REPORT: 'Lab reports', RADIOLOGY_REPORT: 'Scan reports', DISCHARGE_SUMMARY: 'Discharge summaries', INVOICE: 'Bills', PAYMENT_RECEIPT: 'Receipts' };
const when = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(iso));

/** Document centre: the PDF copies the hospital saved when each record was finalized. */
export default function DocumentsPage() {
  const { profile } = usePatient();
  const [rows, setRows] = useState<Doc[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [kind, setKind] = useState<Kind | 'ALL'>('ALL');
  const [older, setOlder] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (profile) api<Doc[]>('/patients/me/documents').then(setRows).catch(setError); }, [profile]);
  const shown = useMemo(() => (rows ?? []).filter((d) => (kind === 'ALL' || d.kind === kind) && (older || d.status !== 'SUPERSEDED')), [rows, kind, older]);
  const kinds = useMemo(() => [...new Set((rows ?? []).map((d) => d.kind))], [rows]);
  const get = (d: Doc) => {
    setBusy(d.id);
    setError(null);
    download(`/patients/me/documents/${d.id}/download`, d.fileName).catch(setError).finally(() => setBusy(null));
  };
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Documents</h1>
        <p className="text-sm text-muted">PDF copies saved by the hospital when each record was finalized. A corrected report or updated bill gets a new copy; older copies stay available.</p>
        <div className="mt-3 rounded-md border border-line bg-surface p-3 text-sm">
          <p className="text-ink"><b>Your health record as data.</b> One file with your visits, vital signs, diagnoses, allergies, medicines and released reports, in the FHIR R4 standard that other hospitals and health apps can read.</p>
          <button className="btn-secondary mt-2" disabled={busy === 'fhir'} onClick={() => { setBusy('fhir'); setError(null); download('/patients/me/fhir', 'my-health-record.fhir.json').catch(setError).finally(() => setBusy(null)); }}>{busy === 'fhir' ? 'Preparing…' : 'Download my health record (FHIR)'}</button>
        </div>
        <div className="mt-4"><FormError error={error} /></div>
        {rows && rows.length ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button className={kind === 'ALL' ? 'btn-primary' : 'btn-secondary'} onClick={() => setKind('ALL')}>All</button>
            {kinds.map((k) => <button key={k} className={kind === k ? 'btn-primary' : 'btn-secondary'} onClick={() => setKind(k)}>{KIND[k]}</button>)}
            <label className="ml-auto flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={older} onChange={(e) => setOlder(e.target.checked)} /> Show older copies</label>
          </div>
        ) : null}
        {rows === null ? <div className="card mt-4 h-24 animate-pulse" /> : shown.length === 0 ? <p className="mt-6 text-sm text-muted">{rows.length ? 'Nothing here with these filters.' : 'No documents yet. Prescriptions, reports, bills and receipts appear here once they are finalized.'}</p> : (
          <ul className="mt-4 space-y-2">{shown.map((d) => (
            <li key={d.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-medium text-navy">{d.title} <span className="font-mono text-sm">{d.number}</span>{d.version > 1 ? <span className="text-sm text-muted"> · version {d.version}</span> : null}</p>
                <p className="text-xs text-muted">{d.hospital.name} · {when(d.generatedAt)} · {Math.max(1, Math.round(d.sizeBytes / 1024))} KB
                  {d.status === 'SUPERSEDED' ? <span className="ml-1 rounded bg-line px-1.5 py-0.5">Replaced by a newer copy</span> : null}
                  {d.status === 'CANCELLED' ? <span className="ml-1 rounded bg-critical/10 px-1.5 py-0.5 text-critical">Cancelled</span> : null}
                </p>
              </div>
              <button className="btn-secondary" disabled={busy === d.id} onClick={() => get(d)}>{busy === d.id ? 'Downloading…' : 'Download PDF'}</button>
            </li>
          ))}</ul>
        )}
      </main>
    </>
  );
}
