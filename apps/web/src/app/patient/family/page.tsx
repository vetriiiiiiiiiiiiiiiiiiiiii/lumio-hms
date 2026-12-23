'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { PortalProfile } from '@lumio/types';
import { addFamilyProfileSchema } from '@lumio/validation';
import { SiteHeader } from '@/components/brand';
import { Field, fieldErrors, FormError } from '@/components/form';
import { api } from '@/lib/api';
import { signOut, usePatient } from '@/lib/patient';
import { RELATIONSHIP_LABEL, setActiveProfile } from '@/lib/profile';

const MAX = 3;
const RELATIONSHIPS = ['SPOUSE', 'FATHER', 'MOTHER', 'SON', 'DAUGHTER', 'BROTHER', 'SISTER', 'GRANDPARENT', 'GRANDCHILD', 'OTHER'] as const;
const empty = { fullName: '', dateOfBirth: '', gender: '', relationship: '', confirmAuthority: false };
const dob = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Family: up to three people share this account and its mobile number, each with their own records. */
export default function FamilyPage() {
  const { me, error: loadError } = usePatient();
  const [profiles, setProfiles] = useState<PortalProfile[] | null>(null);
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<PortalProfile | null>(null);

  const load = () => api<PortalProfile[]>('/patients/me/profiles').then(setProfiles).catch(setError);
  useEffect(() => {
    if (me) void load();
  }, [me]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target instanceof HTMLInputElement && e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAdded(null);
    const parsed = addFamilyProfileSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const p = await api<PortalProfile>('/patients/me/profiles', { body: parsed.data });
      setAdded(p);
      setForm(empty);
      await load();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const openFor = (p: PortalProfile, page: string) => {
    setActiveProfile(p.relationship === 'SELF' ? null : p.id);
    window.location.assign(page);
  };

  return (
    <>
      <SiteHeader>
        <Link href="/patient" className="btn-ghost">Dashboard</Link>
        <button className="btn-secondary" onClick={() => signOut()}>Sign out</button>
      </SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-5 py-8">
        <div>
          <h1 className="text-2xl font-semibold text-navy">Family</h1>
          <p className="mt-1 text-sm text-muted">
            Up to {MAX} people can use this account and its mobile number, for example you, your spouse and your son. Each person has their own patient ID and records. Choose who you are viewing at the top of any page.
          </p>
        </div>
        <FormError error={loadError ?? error} />

        <section className="card divide-y divide-line">
          {profiles === null ? (
            <p className="p-4 text-sm text-muted">Loading…</p>
          ) : (
            profiles.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-navy">{p.fullName} <span className="text-sm font-normal text-muted">· {RELATIONSHIP_LABEL[p.relationship]}</span></p>
                  <p className="text-xs text-muted">{p.globalPatientId} · born {dob.format(new Date(`${p.dateOfBirth}T00:00:00Z`))}</p>
                </div>
                <button className="btn-secondary" onClick={() => openFor(p, '/patient/book')}>Book for {p.relationship === 'SELF' ? 'yourself' : p.fullName.split(' ')[0]}</button>
              </div>
            ))
          )}
        </section>

        {added ? <p className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-navy">{added.fullName} was added with patient ID {added.globalPatientId}. <button type="button" className="font-semibold text-primary underline" onClick={() => openFor(added, '/patient/health')}>Answer the health questions for {added.fullName.split(' ')[0]}</button></p> : null}

        {profiles && profiles.length < MAX ? (
          <form onSubmit={submit} className="card space-y-4 p-5" noValidate>
            <h2 className="text-lg font-semibold text-navy">Add a family member</h2>
            <Field label="Full name" name="fullName" value={form.fullName} onChange={set('fullName')} error={errors.fullName} autoComplete="off" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Date of birth" name="dateOfBirth" type="date" value={form.dateOfBirth} onChange={set('dateOfBirth')} error={errors.dateOfBirth} />
              <div>
                <label htmlFor="gender" className="field-label">Gender</label>
                <select id="gender" className={`field-input ${errors.gender ? 'border-critical' : ''}`} value={form.gender} onChange={set('gender')}>
                  <option value="">Choose…</option>
                  <option value="FEMALE">Female</option>
                  <option value="MALE">Male</option>
                  <option value="OTHER">Other</option>
                  <option value="UNDISCLOSED">Prefer not to say</option>
                </select>
                {errors.gender ? <p className="mt-1 text-xs text-critical">Choose a gender</p> : null}
              </div>
            </div>
            <div>
              <label htmlFor="relationship" className="field-label">Relationship to you</label>
              <select id="relationship" className={`field-input ${errors.relationship ? 'border-critical' : ''}`} value={form.relationship} onChange={set('relationship')}>
                <option value="">Choose…</option>
                {RELATIONSHIPS.map((r) => <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>)}
              </select>
              {errors.relationship ? <p className="mt-1 text-xs text-critical">Choose how this person is related to you</p> : null}
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.confirmAuthority} onChange={set('confirmAuthority')} />
              <span>I may book appointments and see records for this person. For an adult, they have agreed to this.</span>
            </label>
            {errors.confirmAuthority ? <p className="text-xs text-critical">{errors.confirmAuthority}</p> : null}
            <p className="text-xs text-muted">They will use your mobile number for appointment messages. Hospital staff can find them by it.</p>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add family member'}</button>
          </form>
        ) : profiles ? (
          <p className="text-sm text-muted">This account already has {MAX} profiles, the most it can hold.</p>
        ) : null}
      </main>
    </>
  );
}
