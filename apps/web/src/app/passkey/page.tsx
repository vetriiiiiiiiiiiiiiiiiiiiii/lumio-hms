'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { AuthShell } from '@/components/auth-shell';
import { Field, FormError } from '@/components/form';
import { api, ApiError } from '@/lib/api';

type LinkInfo =
  | { kind: 'register'; email: string; expiresAt: string; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }
  | { kind: 'approve'; email: string; userCode: string; expiresAt: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] };

/**
 * One-time passkey links opened from the hospital app (or account settings): add a passkey, or
 * approve a hospital-app sign-in. Passkeys belong to this website's address, which is why these
 * steps happen here in the browser and not inside the app.
 */
function PasskeyLink() {
  const token = useSearchParams().get('token') ?? '';
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return setError(new ApiError(400, 'PASSKEY_LINK_INVALID', 'This link is incomplete. Start again from the app.'));
    api<LinkInfo>('/auth/passkeys/link/options', { body: { token }, auth: false }).then(setInfo, setError);
  }, [token]);

  async function run() {
    if (!info) return;
    setBusy(true);
    setError(null);
    try {
      if (info.kind === 'register') {
        const response = await startRegistration({ optionsJSON: info.options });
        await api('/auth/passkeys/link/register', { body: { token, name: name.trim() || 'Passkey', response }, auth: false });
        setDone('Passkey added. Next time you sign in, choose “Use a passkey” instead of typing a code. You can close this tab.');
      } else {
        const response = await startAuthentication({ optionsJSON: info.options });
        await api('/auth/passkeys/link/approve', { body: { token, response }, auth: false });
        setDone('Sign-in approved. Go back to the Lumio HMS app; it will finish signing you in. You can close this tab.');
      }
    } catch (e) {
      // The browser's own dialog was cancelled or timed out.
      setError(e instanceof Error && e.name === 'NotAllowedError' ? new ApiError(400, 'PASSKEY_CANCELLED', 'The passkey request was cancelled or timed out. Try again.') : e);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthShell title="Done" subtitle={done}>
        <p className="text-sm text-muted">This page did not sign you in to the website.</p>
      </AuthShell>
    );
  }
  if (!info) {
    return (
      <AuthShell title="Passkey" subtitle={error ? undefined : 'Checking the link…'}>
        <FormError error={error} />
      </AuthShell>
    );
  }
  return info.kind === 'register' ? (
    <AuthShell title="Add a passkey" subtitle={`For ${info.email}. Use your phone, this computer's fingerprint or face sign-in, or a security key.`}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <FormError error={error} />
        <Field label="Name for this passkey" name="name" placeholder="e.g. Work laptop" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Waiting for your passkey…' : 'Create passkey'}</button>
      </form>
    </AuthShell>
  ) : (
    <AuthShell title="Approve sign-in" subtitle={`The Lumio HMS app is signing in ${info.email}.`}>
      <div className="space-y-4">
        <FormError error={error} />
        <div className="rounded-md border border-line bg-surface p-4 text-center">
          <p className="text-sm text-muted">Check that the app shows this code</p>
          <p className="mt-1 font-mono text-2xl font-semibold tracking-widest text-ink">{info.userCode}</p>
        </div>
        <p className="text-sm text-muted">If the code is different, or you did not just sign in, close this page.</p>
        <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => void run()}>{busy ? 'Waiting for your passkey…' : 'Approve with passkey'}</button>
      </div>
    </AuthShell>
  );
}

export default function PasskeyPage() {
  return (
    <Suspense>
      <PasskeyLink />
    </Suspense>
  );
}
