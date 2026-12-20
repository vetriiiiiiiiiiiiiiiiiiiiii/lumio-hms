import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { MeResponse } from '@lumio/types';
import { api } from '../lib/api';
import { ErrorBox, Field, Logo } from '../components/ui';
import { RecoveryCodes } from '../components/RecoveryCodes';

/** TOTP enrolment. Mandatory for administrator roles before anything else can be used. */
export function MfaSetup({ me, onDone, onCancel, required }: { me: MeResponse; onDone: () => Promise<void>; onCancel: () => void; required?: boolean }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    api<{ secret: string; otpauthUri: string }>('/auth/mfa/setup', { method: 'POST' })
      .then(async (s) => setSetup({ ...s, qr: await QRCode.toDataURL(s.otpauthUri, { margin: 1, width: 200 }) }))
      .catch(setError);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ recoveryCodes: string[] }>('/auth/mfa/enable', { body: { code } });
      setCodes(r.recoveryCodes);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="card w-full max-w-xl p-8">
        <Logo />
        <h1 className="mt-6 text-xl font-semibold text-navy">Set up two-factor authentication</h1>
        <p className="mt-1 text-sm text-muted">
          {required ? 'Your role requires a second sign-in step. ' : ''}Scan the code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…), then enter the 6-digit code.
        </p>
        <ErrorBox error={error} />
        {codes ? (
          <div className="mt-6"><RecoveryCodes codes={codes} email={me.email} onDone={() => void onDone()} doneLabel="Continue" /></div>
        ) : setup ? (
          <div className="mt-6 grid gap-6 sm:grid-cols-[200px_1fr]">
            <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200} className="rounded-md border border-line" />
            <form onSubmit={submit} className="space-y-4">
              <div>
                <p className="field-label">Or enter this key</p>
                <code className="block break-all rounded-md bg-canvas px-3 py-2 font-mono text-sm text-navy">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
                <p className="mt-1 text-xs text-muted">Account: {me.email}</p>
              </div>
              <Field label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
              <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? 'Verifying…' : 'Turn on'}</button>
            </form>
          </div>
        ) : !error ? (
          <div className="mt-6 h-[200px] animate-pulse rounded-md bg-canvas" />
        ) : null}
        {codes ? null : <button className="btn-ghost mt-4" onClick={onCancel}>{required ? 'Sign out' : 'Cancel'}</button>}
      </div>
    </div>
  );
}
