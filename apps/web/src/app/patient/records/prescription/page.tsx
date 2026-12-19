'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { fmtLongDate } from '@/lib/booking';
import { usePatient } from '@/lib/patient';

interface View {
  prescriptionNumber: string;
  status: string;
  finalizedAt: string;
  notes: string | null;
  isFinal: boolean;
  hospital: { name: string; addressLine1: string | null; city: string | null; state: string | null; phone: string | null };
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  visit: { visitNumber: string };
  prescriber: { fullName: string; qualifications: string | null; specialization: string | null; registrationNumber: string | null };
  items: Array<{ id: string; medicineName: string; strength: string | null; form: string | null; dose: string; route: string; frequency: string; durationDays: number | null; quantity: number | null; timing: string; instructions: string | null }>;
}
const TIMING: Record<string, string> = { ANY: '', AFTER_FOOD: 'after food', BEFORE_FOOD: 'before food', WITH_FOOD: 'with food', EMPTY_STOMACH: 'on an empty stomach', BEDTIME: 'at bedtime' };

export default function PrescriptionPage() {
  return <Suspense fallback={null}><PrescriptionView /></Suspense>;
}

function PrescriptionView() {
  const id = useSearchParams().get('id');
  const { profile } = usePatient();
  const [p, setP] = useState<View | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (profile && id && /^[0-9a-f-]{36}$/i.test(id)) api<View>(`/patients/me/prescriptions/${id}`).then(setP).catch(setError);
  }, [profile, id]);
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
      <div className="mb-4 flex justify-between print:hidden"><Link href="/patient/records" className="btn-ghost">← My records</Link>{p ? <button className="btn-primary" onClick={() => window.print()}>Print or save as PDF</button> : null}</div>
      <FormError error={error} />
      {!id ? <p className="text-sm text-muted">No prescription selected.</p> : !p ? (!error ? <div className="card h-64 animate-pulse" /> : null) : (
        <article className="card relative p-6 text-sm print:border-0 print:shadow-none">
          {!p.isFinal ? <p className="mb-3 rounded-md bg-warning/10 px-3 py-2 font-medium">{p.status === 'CANCELLED' ? 'Cancelled by the doctor — do not use.' : 'Replaced by a newer prescription — do not use.'}</p> : null}
          <header className="flex justify-between border-b-2 border-primary pb-2">
            <div><p className="text-lg font-bold text-navy">{p.hospital.name}</p><p className="text-xs text-muted">{[p.hospital.addressLine1, p.hospital.city, p.hospital.state].filter(Boolean).join(', ')}{p.hospital.phone ? ` · ${p.hospital.phone}` : ''}</p></div>
            <div className="text-right text-xs"><p className="font-mono font-semibold">{p.prescriptionNumber}</p><p>{fmtLongDate(p.finalizedAt)}</p><p>Visit {p.visit.visitNumber}</p></div>
          </header>
          <p className="py-2 text-xs"><b>{p.patient.fullName}</b> · {p.patient.globalPatientId} · DOB {p.patient.dateOfBirth}</p>
          <p className="text-xl font-bold text-navy">℞</p>
          <ol className="mt-1 space-y-2">{p.items.map((i, n) => (
            <li key={i.id}><b>{n + 1}. {i.medicineName}</b> {i.strength} {i.form ? `(${i.form})` : ''}<br /><span className="text-muted">{i.dose}, {i.route.toLowerCase()}, {i.frequency.toLowerCase()}{TIMING[i.timing] ? `, ${TIMING[i.timing]}` : ''}{i.durationDays ? `, for ${i.durationDays} days` : ''}{i.quantity ? ` · quantity ${i.quantity}` : ''}</span>{i.instructions ? <><br /><span>{i.instructions}</span></> : null}</li>
          ))}</ol>
          {p.notes ? <p className="mt-3 text-xs">Notes: {p.notes}</p> : null}
          <footer className="mt-8 text-right text-xs"><p className="font-semibold">{p.prescriber.fullName}</p><p>{[p.prescriber.qualifications, p.prescriber.specialization].filter(Boolean).join(', ')}</p>{p.prescriber.registrationNumber ? <p>Reg. no. {p.prescriber.registrationNumber}</p> : null}</footer>
          <p className="mt-6 text-[11px] text-muted">Issued through Lumio HMS. Take medicines only as prescribed; ask your doctor or pharmacist if unsure.</p>
        </article>
      )}
    </main>
  );
}
