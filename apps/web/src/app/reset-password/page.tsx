'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { Field, fieldErrors, FormError } from '@/components/form';
import { api } from '@/lib/api';

/** Used by password-reset emails and staff invitation emails. */
function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password/reset', { body: { token, newPassword: password }, auth: false });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <AuthShell title="Link incomplete" subtitle="Open the link from your email again, or request a new one." >{null}</AuthShell>;
  if (done) {
    return (
      <AuthShell title="Password set" subtitle="You can now sign in. Hospital staff: open the Lumio HMS hospital app.">
        <div className="grid gap-2">
          <a href="/patient/login" className="btn-primary">Patient sign in</a>
          <a href="/hospital" className="btn-secondary">Get the hospital app</a>
        </div>
      </AuthShell>
    );
  }
  const errs = fieldErrors(error);
  return (
    <AuthShell title="Set a new password" subtitle="Use at least 12 characters. A short sentence works well.">
      <form method="post" onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errs.newPassword} required />
        <Field label="Confirm password" name="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={mismatch ? 'Passwords do not match' : undefined} required />
        <button className="btn-primary w-full" disabled={busy || mismatch || password.length === 0}>{busy ? 'Saving…' : 'Set password'}</button>
      </form>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return <Suspense><ResetForm /></Suspense>;
}
