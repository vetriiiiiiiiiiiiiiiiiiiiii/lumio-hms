'use client';

import { useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { addPatientProfileSchema } from '@lumio/validation';
import { AuthShell } from '@/components/auth-shell';
import { Field, fieldErrors, FormError } from '@/components/form';
import { api, ensureSession } from '@/lib/api';
import { signOut } from '@/lib/patient';

/**
 * One email for staff and patient: a hospital staff account that signed in here adds a patient
 * profile to itself. The password is asked again so only the account owner can do this.
 */
export default function AddPatientProfilePage() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [form, setForm] = useState({ phone: '', dateOfBirth: '', password: '', acceptTerms: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      if (!(await ensureSession())) return window.location.replace('/patient/login');
      const m = await api<MeResponse>('/auth/me').catch(() => null);
      if (!m) return window.location.replace('/patient/login');
      if (m.patient) return window.location.replace('/patient');
      setMe(m);
    })();
  }, []);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = addPatientProfileSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await api('/auth/me/patient-profile', { body: parsed.data });
      window.location.replace('/patient');
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!me) return null;
  return (
    <AuthShell
      title="Add a patient profile"
      subtitle={`${me.email} is a hospital staff account. Add a patient profile to it to book appointments and see your own records with the same sign-in.`}
      aside={<>Not now? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => void signOut()}>Sign out</button></>}
    >
      <form method="post" onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        <p className="text-sm text-muted">Your patient name will be <b className="text-ink">{me.fullName}</b>. You get a new patient ID; if you were registered at a hospital before, reception can merge the two records.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mobile number" name="phone" type="tel" autoComplete="tel" placeholder="98765 43210" value={form.phone} onChange={set('phone')} error={errors.phone} required />
          <Field label="Date of birth" name="dateOfBirth" type="date" max={new Date().toISOString().slice(0, 10)} value={form.dateOfBirth} onChange={set('dateOfBirth')} error={errors.dateOfBirth} required />
        </div>
        <Field label="Your password (to confirm)" name="password" type="password" autoComplete="current-password" value={form.password} onChange={set('password')} error={errors.password} required />
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={form.acceptTerms} onChange={set('acceptTerms')} />
          <span>I agree to the terms of use and the privacy notice, including how my health information is used for my care.</span>
        </label>
        {errors.acceptTerms ? <p className="-mt-2 text-xs text-critical">{errors.acceptTerms}</p> : null}
        <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Adding…' : 'Add patient profile'}</button>
      </form>
    </AuthShell>
  );
}
