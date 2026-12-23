'use client';

import { useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import type { LoginResponse, MeResponse } from '@lumio/types';
import { AuthShell } from '@/components/auth-shell';
import { Field, FormError } from '@/components/form';
import { api, setAccessToken } from '@/lib/api';

export default function PatientLoginPage() {
  const [step, setStep] = useState<'credentials' | 'mfa' | 'forgot' | 'forgot-sent'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [challenge, setChallenge] = useState('');
  const [passkey, setPasskey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function finish(res: LoginResponse) {
    if (res.mfaRequired) {
      setChallenge(res.challengeToken);
      setPasskey(Boolean(res.passkeyAvailable));
      setStep('mfa');
      return;
    }
    setAccessToken(res.accessToken);
    const me = await api<MeResponse>('/auth/me');
    // Staff accounts without a patient profile can add one (one email for both).
    window.location.replace(me.patient ? '/patient' : '/patient/add-profile');
  }

  async function signInWithPasskey() {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/auth/passkeys/sign-in/options', { body: { challengeToken: challenge }, auth: false });
      const response = await startAuthentication({ optionsJSON });
      await finish(await api<LoginResponse>('/auth/passkeys/sign-in/verify', { body: { challengeToken: challenge, response }, auth: false }));
    } catch (e) {
      setError(e instanceof Error && e.name === 'NotAllowedError' ? new Error('The passkey request was cancelled or timed out.') : e);
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (step === 'credentials') await finish(await api<LoginResponse>('/auth/login', { body: { email, password }, auth: false }));
      else if (step === 'mfa') await finish(await api<LoginResponse>('/auth/mfa/verify', { body: useRecovery ? { challengeToken: challenge, recoveryCode: code } : { challengeToken: challenge, code }, auth: false }));
      else if (step === 'forgot') {
        await api('/auth/password/forgot', { body: { email }, auth: false });
        setStep('forgot-sent');
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (step === 'forgot-sent') {
    return (
      <AuthShell title="Check your email" subtitle={`If an account exists for ${email}, we sent a link to reset your password. It expires in 30 minutes.`}>
        <button className="btn-secondary w-full" onClick={() => setStep('credentials')}>Back to sign in</button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={step === 'mfa' ? 'Two-factor authentication' : step === 'forgot' ? 'Reset your password' : 'Sign in to the patient portal'}
      subtitle={step === 'mfa' ? (useRecovery ? 'Enter one of your saved recovery codes. Each works once.' : 'Enter the 6-digit code from your authenticator app.') : step === 'forgot' ? 'We will email you a reset link.' : undefined}
      aside={step === 'credentials' ? <>New to Lumio? <a href="/patient/register" className="font-semibold text-primary hover:underline">Create an account</a></> : null}
    >
      <form method="post" onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        {step === 'mfa' ? (
          <>
            {useRecovery ? (
              <Field key="recovery" label="Recovery code" name="recoveryCode" autoComplete="off" maxLength={14} placeholder="abcde-12345" value={code} onChange={(e) => setCode(e.target.value)} autoFocus required />
            ) : (
              <Field key="totp" label="Authentication code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required />
            )}
            <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(null); }}>
              {useRecovery ? 'Use the authenticator app instead' : 'Lost your phone? Use a recovery code'}
            </button>
            {passkey ? (
              <button type="button" className="btn-secondary w-full" disabled={busy} onClick={() => void signInWithPasskey()}>Use a passkey instead</button>
            ) : null}
          </>
        ) : (
          <Field label="Email or mobile number" name="email" type="text" inputMode="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
        )}
        {step === 'credentials' ? (
          <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        ) : null}
        <button type="submit" className="btn-primary w-full" disabled={busy}>
          {busy ? 'Please wait…' : step === 'forgot' ? 'Send reset link' : step === 'mfa' ? 'Verify' : 'Sign in'}
        </button>
        {step === 'credentials' ? (
          <button type="button" className="btn-ghost w-full" onClick={() => { setError(null); setStep('forgot'); }}>Forgot password?</button>
        ) : (
          <button type="button" className="btn-ghost w-full" onClick={() => { setError(null); setStep('credentials'); }}>Back</button>
        )}
      </form>
    </AuthShell>
  );
}
