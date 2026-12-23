'use client';

import { useState } from 'react';
import type { LoginResponse } from '@lumio/types';
import { patientRegistrationSchema } from '@lumio/validation';
import { Steps } from '@lumio/ui/health-questions';
import { AuthShell } from '@/components/auth-shell';
import { Field, fieldErrors, FormError } from '@/components/form';
import { api, setAccessToken } from '@/lib/api';

export default function RegisterPage() {
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', dateOfBirth: '', password: '', acceptTerms: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [show, setShow] = useState(false);
  const [done, setDone] = useState<{ globalPatientId: string; verificationEmailSent: boolean } | null>(null);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (step === 0) {
      const you = patientRegistrationSchema.pick({ fullName: true, phone: true, dateOfBirth: true }).safeParse(form);
      setErrors(you.success ? {} : Object.fromEntries(you.error.issues.map((i) => [i.path.join('.'), i.message])));
      if (you.success) setStep(1);
      return;
    }
    const parsed = patientRegistrationSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const res = await api<{ globalPatientId: string; verificationEmailSent: boolean }>('/auth/register', { body: form, auth: false });
      const login = await api<LoginResponse>('/auth/login', { body: { email: parsed.data.email, password: form.password }, auth: false });
      if (!login.mfaRequired) setAccessToken(login.accessToken);
      setDone(res);
    } catch (err) {
      const bad = fieldErrors(err);
      setErrors(bad);
      if (bad.fullName || bad.phone || bad.dateOfBirth) setStep(0);
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthShell title="Your Lumio account is ready" subtitle="Use this patient ID at any Lumio hospital.">
        <div className="rounded-md border border-primary/30 bg-primary-subtle p-4 text-center">
          <p className="text-xs uppercase tracking-wide text-muted">Lumio patient ID</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-navy">{done.globalPatientId}</p>
        </div>
        <p className="mt-4 text-sm text-muted">
          {done.verificationEmailSent ? `We sent a verification link to ${form.email}.` : 'We could not send the verification email right now. You can resend it from your dashboard.'}
        </p>
        <p className="mt-4 text-sm text-ink">Next, answer a few health questions so the doctor is ready for you. It takes about 2 minutes.</p>
        <a href="/patient/health" className="btn-primary mt-4 w-full">Answer health questions</a>
        <a href="/patient" className="btn-ghost mt-2 w-full">Do this later</a>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Create your patient account"
      subtitle="Register once and use the same patient ID at every Lumio hospital."
      aside={<>Already registered? <a href="/patient/login" className="font-semibold text-primary hover:underline">Sign in</a></>}
    >
      <form method="post" onSubmit={submit} className="space-y-4" noValidate>
        <Steps labels={['About you', 'Sign-in details']} current={step} />
        <FormError error={error} />
        {step === 0 ? (
          <>
            <Field label="Full name" name="fullName" autoComplete="name" value={form.fullName} onChange={set('fullName')} error={errors.fullName} hint="As on your ID card." required />
            <Field label="Mobile number" name="phone" type="tel" autoComplete="tel" placeholder="98765 43210" value={form.phone} onChange={set('phone')} error={errors.phone} hint="You can add two family members to this number after signing up." required />
            <Field label="Date of birth" name="dateOfBirth" type="date" max={new Date().toISOString().slice(0, 10)} value={form.dateOfBirth} onChange={set('dateOfBirth')} error={errors.dateOfBirth} required />
            <button type="submit" className="btn-primary w-full">Next →</button>
          </>
        ) : (
          <>
            <Field label="Email" name="email" type="email" autoComplete="email" value={form.email} onChange={set('email')} error={errors.email} hint="Your reports, prescriptions and bills are sent here." required />
            <div>
              <Field label="Password" name="password" type={show ? 'text' : 'password'} autoComplete="new-password" hint="At least 12 characters. A short sentence is easy to remember." value={form.password} onChange={set('password')} error={errors.password} required />
              <button type="button" className="mt-1 text-sm font-medium text-primary hover:underline" aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Hide password' : 'Show password'}</button>
            </div>
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={form.acceptTerms} onChange={set('acceptTerms')} />
              <span>I agree to the terms of use and the privacy notice, including how my health information is used for my care.</span>
            </label>
            {errors.acceptTerms ? <p className="-mt-2 text-xs text-critical">{errors.acceptTerms}</p> : null}
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => setStep(0)}>← Back</button>
              <button type="submit" className="btn-primary flex-1" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
            </div>
          </>
        )}
      </form>
    </AuthShell>
  );
}
