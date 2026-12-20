import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { ErrorBox, Field, PageHeader, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface Settings {
  id: string; code: string; name: string; legalName: string | null; status: string; timezone: string; phone: string | null; email: string | null;
  addressLine1: string | null; addressLine2: string | null; city: string | null; state: string | null; postalCode: string | null;
  documents: { registrationNumber: string | null; documentFooter: string | null };
}
type Form = Record<'name' | 'legalName' | 'phone' | 'email' | 'addressLine1' | 'addressLine2' | 'city' | 'state' | 'postalCode' | 'registrationNumber' | 'documentFooter', string>;

const toForm = (s: Settings): Form => ({
  name: s.name, legalName: s.legalName ?? '', phone: s.phone ?? '', email: s.email ?? '', addressLine1: s.addressLine1 ?? '', addressLine2: s.addressLine2 ?? '',
  city: s.city ?? '', state: s.state ?? '', postalCode: s.postalCode ?? '', registrationNumber: s.documents.registrationNumber ?? '', documentFooter: s.documents.documentFooter ?? '',
});

/** The hospital's profile and what appears on its printed documents. Activation stays with Lumio. */
export function HospitalSettings({ hospital }: { hospital: Hospital }) {
  const [s, setS] = useState<Settings | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const url = `/hospitals/${hospital.hospitalId}/settings`;
  useEffect(() => { api<Settings>(url).then((r) => { setS(r); setF(toForm(r)); }).catch(act.setError); }, [url]);
  if (!s || !f) return <div className="max-w-3xl"><ErrorBox error={act.error} /><div className="card h-64 animate-pulse" /></div>;

  const original = toForm(s);
  const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== original[k as keyof Form]).map(([k, v]) => [k, v.trim() === '' ? (k === 'name' ? undefined : null) : v.trim()]));
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setSaved(false); setF({ ...f, [k]: e.target.value }); };
  const save = () => act.run(async () => {
    const r = await api<Settings>(url, { method: 'PATCH', body: changes });
    setS(r);
    setF(toForm(r));
    setSaved(true);
  });

  return (
    <div className="max-w-3xl">
      <PageHeader title="Hospital settings" subtitle={`${s.code} · ${s.timezone} · ${s.status === 'ACTIVE' ? 'Active' : s.status}`} />
      <ErrorBox error={act.error} />
      <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <section className="card grid gap-3 p-4 md:grid-cols-2">
          <h2 className="font-semibold text-navy md:col-span-2">Profile</h2>
          <Field label="Hospital name" value={f.name} onChange={set('name')} required minLength={2} />
          <Field label="Legal name" value={f.legalName} onChange={set('legalName')} />
          <Field label="Phone" value={f.phone} onChange={set('phone')} placeholder="+91 …" />
          <Field label="Email" type="email" value={f.email} onChange={set('email')} />
          <Field label="Address line 1" value={f.addressLine1} onChange={set('addressLine1')} />
          <Field label="Address line 2" value={f.addressLine2} onChange={set('addressLine2')} />
          <Field label="City" value={f.city} onChange={set('city')} />
          <Field label="State" value={f.state} onChange={set('state')} />
          <Field label="PIN code" value={f.postalCode} onChange={set('postalCode')} />
        </section>
        <section className="card grid gap-3 p-4">
          <h2 className="font-semibold text-navy">Printed documents</h2>
          <p className="text-xs text-muted">Shown on prescriptions, reports, invoices and receipts with the hospital name and contact details above.</p>
          <Field label="Registration number" value={f.registrationNumber} onChange={set('registrationNumber')} hint="For example the clinical establishment registration" />
          <label className="block text-sm"><span className="mb-1 block font-medium">Footer text</span><textarea className="field-input" rows={2} maxLength={300} value={f.documentFooter} onChange={set('documentFooter')} /></label>
        </section>
        <div className="flex items-center justify-end gap-3">
          {saved ? <span className="text-sm text-success">Saved</span> : null}
          <button className="btn-primary" disabled={act.busy || Object.keys(changes).length === 0}>{act.busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </div>
  );
}
