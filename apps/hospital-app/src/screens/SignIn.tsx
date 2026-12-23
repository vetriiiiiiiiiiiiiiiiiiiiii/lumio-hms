import logo from '../assets/lumio-logo.png';
import { useEffect, useRef, useState } from 'react';
import type { LoginResponse } from '@lumio/types';
import { api, ApiError, auth, checkServer, defaultServer, getServer, isWebApp, setServer } from '../lib/api';
import { ErrorBox, Field, Logo } from '../components/ui';
import { openInBrowser } from '../lib/host';

export function SignIn({ onSignedIn, sessionEnded }: { onSignedIn: () => Promise<void>; sessionEnded: boolean }) {
  const [step, setStep] = useState<'credentials' | 'mfa' | 'server'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [challenge, setChallenge] = useState('');
  const [passkeyAvailable, setPasskeyAvailable] = useState(false);
  const [waiting, setWaiting] = useState<{ userCode: string; url: string } | null>(null);
  const stopWaiting = useRef<() => void>(() => undefined);
  const [server, setServerInput] = useState(getServer());
  const [online, setOnline] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    void checkServer().then(setOnline);
  }, [step]);

  async function complete(res: LoginResponse) {
    if (res.mfaRequired) {
      setChallenge(res.challengeToken);
      setPasskeyAvailable(Boolean(res.passkeyAvailable));
      setCode('');
      setUseRecovery(false);
      setStep('mfa');
      return;
    }
    auth.set({ accessToken: res.accessToken, refreshToken: res.refreshToken, expiresIn: res.expiresIn, tokenType: 'Bearer' });
    const me = await api<{ userType: string }>('/auth/me');
    if (me.userType === 'PATIENT') {
      await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
      auth.set(null);
      throw new ApiError(403, 'PATIENT_ACCOUNT', 'This is a patient account. Patients use the website hms.lumiodigital.store.');
    }
    await onSignedIn();
  }

  useEffect(() => () => stopWaiting.current(), []);

  /**
   * Passkeys belong to the website's address, so the app opens a one-time link in the system browser,
   * shows a short code, and waits for the person to approve there. Only this app holds the secret that
   * collects the session.
   */
  async function signInWithPasskey() {
    setError(null);
    try {
      const start = await api<{ requestId: string; pollSecret: string; userCode: string; url: string; expiresAt: string }>('/auth/passkeys/app-sign-in/start', { body: { challengeToken: challenge }, auth: false });
      setWaiting({ userCode: start.userCode, url: start.url });
      openInBrowser(start.url);
      let stopped = false;
      stopWaiting.current = () => { stopped = true; };
      const until = new Date(start.expiresAt).getTime();
      while (!stopped && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 2000));
        if (stopped) return;
        const res = await api<LoginResponse | { pending: true }>('/auth/passkeys/app-sign-in/complete', { body: { requestId: start.requestId, pollSecret: start.pollSecret }, auth: false });
        if (!('pending' in res)) {
          setWaiting(null);
          await complete(res);
          return;
        }
      }
      if (!stopped) throw new ApiError(401, 'MFA_CHALLENGE_INVALID', 'The passkey sign-in timed out. Please try again.');
    } catch (err) {
      setWaiting(null);
      setError(err);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (step === 'credentials') await complete(await api<LoginResponse>('/auth/login', { body: { email, password }, auth: false }));
      else if (step === 'mfa') await complete(await api<LoginResponse>('/auth/mfa/verify', { body: useRecovery ? { challengeToken: challenge, recoveryCode: code } : { challengeToken: challenge, code }, auth: false }));
      else {
        const url = server.trim();
        if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error('Enter a full address, for example https://hms.lumiodigital.store');
        setServer(url);
        setStep('credentials');
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full">
      <aside className="hidden w-[42%] flex-col justify-between bg-black p-10 text-white lg:flex">
        <img src={logo} width={300} alt="Lumio Hospital Management" className="-ml-3 max-w-full" />
        <div>
          <h1 className="text-3xl font-semibold leading-tight tracking-tight">One connected hospital.</h1>
          <p className="mt-3 max-w-sm text-white/70">Reception, clinical, diagnostics, pharmacy and billing in one place, for every Lumio hospital you work in.</p>
        </div>
        <p className="text-xs text-white/50">Lumio Digital Enterprises · v{__APP_VERSION__}</p>
      </aside>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="lg:hidden"><Logo /></div>
          <h2 className="mt-6 text-xl font-semibold text-navy lg:mt-0">
            {step === 'mfa' ? 'Two-factor authentication' : step === 'server' ? 'Server address' : 'Sign in'}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {step === 'mfa' ? (useRecovery ? 'Enter one of the recovery codes you saved when you set up two-factor sign-in. Each works once.' : 'Enter the 6-digit code from your authenticator app.') : step === 'server' ? 'Only change this if your administrator asks you to.' : 'Use the work account your hospital created for you.'}
          </p>
          {sessionEnded && step === 'credentials' ? <p className="mt-4 rounded-md bg-warning/10 px-3 py-2 text-sm text-navy">Your session ended. Please sign in again.</p> : null}
          <form className="mt-6 space-y-4" onSubmit={submit} noValidate>
            <ErrorBox error={error} />
            {step === 'credentials' ? (
              <>
                <Field label="Work email" name="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
                <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </>
            ) : step === 'mfa' ? (
              <>
                {useRecovery ? (
                  <Field key="recovery" label="Recovery code" name="recoveryCode" autoComplete="off" spellCheck={false} maxLength={14} placeholder="abcde-12345" value={code} onChange={(e) => setCode(e.target.value)} autoFocus required />
                ) : (
                  <Field key="totp" label="Authentication code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required />
                )}
                <button type="button" className="text-sm text-primary hover:underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(null); }}>
                  {useRecovery ? 'Use the authenticator app instead' : 'Lost your phone? Use a recovery code'}
                </button>
                {useRecovery ? <p className="text-xs text-muted">No codes either? Ask your hospital administrator to reset two-factor sign-in for you.</p> : null}
                {passkeyAvailable && !waiting ? (
                  <button type="button" className="btn-secondary w-full" onClick={() => void signInWithPasskey()}>Use a passkey (opens your browser)</button>
                ) : null}
                {waiting ? (
                  <div className="rounded-md border border-line bg-canvas p-3 text-center" role="status">
                    <p className="text-sm text-muted">Approve the sign-in in your browser. Check it shows this code:</p>
                    <p className="mt-1 font-mono text-xl font-semibold tracking-widest text-ink">{waiting.userCode}</p>
                    <div className="mt-2 flex justify-center gap-3 text-sm">
                      <button type="button" className="text-primary hover:underline" onClick={() => openInBrowser(waiting.url)}>Open the browser again</button>
                      <button type="button" className="text-muted hover:underline" onClick={() => { stopWaiting.current(); setWaiting(null); }}>Cancel</button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <Field label="Server" name="server" value={server} onChange={(e) => setServerInput(e.target.value)} hint={`Default: ${defaultServer}`} autoFocus />
            )}
            <button className="btn-primary w-full" disabled={busy}>{busy ? 'Please wait…' : step === 'mfa' ? 'Verify' : step === 'server' ? 'Save' : 'Sign in'}</button>
            {step !== 'credentials' ? <button type="button" className="btn-ghost w-full" onClick={() => { setError(null); setStep('credentials'); }}>Back</button> : null}
          </form>
          {step === 'credentials' ? (
            <div className="mt-8 flex items-center justify-between text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${online === null ? 'bg-line' : online ? 'bg-success' : 'bg-critical'}`} />
                {online === null ? 'Checking server…' : online ? 'Connected' : 'Server unreachable'} · {getServer().replace(/^https?:\/\//, '')}
              </span>
              {isWebApp ? null : <button className="hover:text-ink hover:underline" onClick={() => { setServerInput(getServer()); setStep('server'); }}>Change</button>}
            </div>
          ) : null}
          <p className="mt-3 text-xs text-muted">Forgot your password? Use “Forgot password” on hms.lumiodigital.store or ask your administrator.</p>
        </div>
      </main>
    </div>
  );
}
