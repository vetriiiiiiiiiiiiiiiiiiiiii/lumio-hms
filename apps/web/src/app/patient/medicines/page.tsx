'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { usePatient } from '@/lib/patient';

interface Row { id: string; token: number; tokenDate: string; status: string; statusLabel: string; hospital: string; prescriptionNumber: string; readyAt: string | null; dispensedAt: string | null; items: Array<{ name: string; status: string; quantityDispensed: number; quantityRequested: number | null }> }
const BADGE: Record<string, string> = { QUEUED: 'bg-warning/15 text-ink', READY: 'bg-primary-subtle text-primary', DISPENSED: 'bg-success/10 text-success', CANCELLED: 'bg-canvas text-muted' };
const LINE: Record<string, string> = { SHORT: 'Part supplied — the rest is not in stock', UNAVAILABLE: 'Not in stock at the pharmacy', SKIPPED: 'Not supplied by the pharmacy' };
const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Where each prescription is at the hospital pharmacy: token, ready to collect, collected. */
export default function MedicinesPage() {
  const { profile } = usePatient();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!profile) return;
    const load = () => api<Row[]>('/patients/me/medicines').then(setRows).catch(setError);
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [profile]);
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <h1 className="text-2xl font-semibold tracking-tight text-navy">My medicines</h1>
        <p className="text-sm text-muted">Show your token number at the pharmacy counter. This page refreshes on its own.</p>
        <div className="mt-4"><FormError error={error} /></div>
        {rows === null ? <div className="card mt-4 h-24 animate-pulse" /> : rows.length === 0 ? <p className="mt-6 text-sm text-muted">No prescriptions have reached the pharmacy yet.</p> : (
          <ul className="mt-4 space-y-3">{rows.map((r) => (
            <li key={r.id} className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-navy">Token {r.token} · {dateFmt.format(new Date(`${r.tokenDate}T00:00:00Z`))}</p>
                <span className={`badge ${BADGE[r.status] ?? 'bg-canvas text-muted'}`}>{r.statusLabel}</span>
              </div>
              <p className="text-xs text-muted">{r.hospital} · prescription <span className="font-mono">{r.prescriptionNumber}</span></p>
              <ul className="mt-2 space-y-1 text-sm">{r.items.map((i, k) => (
                <li key={k}>{i.name}{r.status === 'DISPENSED' && i.quantityDispensed ? <span className="text-muted"> · {i.quantityDispensed} given</span> : null}{LINE[i.status] ? <span className="block text-xs text-muted">{LINE[i.status]}. Ask your doctor or pharmacist what to do.</span> : null}</li>
              ))}</ul>
            </li>
          ))}</ul>
        )}
      </main>
    </>
  );
}
