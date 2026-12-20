import { useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api } from '../lib/api';
import { ErrorBox, Field, fieldErrors, fmtDateTime, PageHeader } from '../components/ui';
import { MfaSetup } from './MfaSetup';
import { RecoveryCodes } from '../components/RecoveryCodes';

interface SessionRow { id: string; createdAt: string; lastUsedAt: string; ipAddress: string | null; userAgent: string | null; current: boolean }

export function Account({ me, onReload, onSignOut }: { me: MeResponse; onReload: () => Promise<void>; onSignOut: () => void }) {
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [settingUpMfa, setSettingUpMfa] = useState(false);
  const load = () => api<SessionRow[]>('/auth/sessions').then(setSessions).catch(() => setSessions([]));
  useEffect(() => {
    void load();
  }, []);

  if (settingUpMfa) return <MfaSetup me={me} onDone={async () => { setSettingUpMfa(false); await onReload(); }} onCancel={() => setSettingUpMfa(false)} />;

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="My account" subtitle={me.email} />
      <section className="card p-5">
        <h2 className="font-semibold text-navy">Two-factor authentication</h2>
        <p className="mt-1 text-sm text-muted">{me.mfaEnabled ? 'On. You are asked for a code from your authenticator app at every sign-in.' : 'Off. Turn it on to protect patient data if your password is ever exposed.'}</p>
        {!me.mfaEnabled ? <button className="btn-primary mt-3" onClick={() => setSettingUpMfa(true)}>Set up</button> : <span className="badge mt-3 bg-success/10 text-success">Enabled</span>}
        {me.mfaEnabled ? <RecoverySection me={me} onReload={onReload} /> : null}
      </section>
      <ChangePassword />
      <section className="card">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="font-semibold text-navy">Signed-in devices</h2>
          <button className="btn-secondary h-8" onClick={async () => { await api('/auth/logout-all', { method: 'POST' }).catch(() => undefined); onSignOut(); }}>Sign out everywhere</button>
        </div>
        <ul className="divide-y divide-line">
          {(sessions ?? []).map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate text-ink">{s.userAgent ?? 'Unknown device'}</p>
                <p className="text-xs text-muted">{s.ipAddress ?? '—'} · last active {fmtDateTime(s.lastUsedAt)}</p>
              </div>
              {s.current ? <span className="badge bg-primary-subtle text-primary">This device</span> : (
                <button className="btn-ghost h-8 text-critical" onClick={async () => { await api(`/auth/sessions/${s.id}`, { method: 'DELETE' }); void load(); }}>Sign out</button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-xs text-muted">Lumio HMS v{__APP_VERSION__}</p>
    </div>
  );
}

function ChangePassword() {
  const [form, setForm] = useState({ currentPassword: '', newPassword: '' });
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await api('/auth/password/change', { body: form });
      setDone(true);
      setForm({ currentPassword: '', newPassword: '' });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card p-5">
      <h2 className="font-semibold text-navy">Change password</h2>
      <form onSubmit={submit} className="mt-3 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><ErrorBox error={error} />{done ? <p className="text-sm text-success">Password changed. Other devices were signed out.</p> : null}</div>
        <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} required />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" hint="At least 12 characters" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} error={errs.newPassword} required />
        <div className="sm:col-span-2"><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button></div>
      </form>
    </section>
  );
}

/** Recovery codes left, and a new set on demand (needs a current authenticator code). */
function RecoverySection({ me, onReload }: { me: MeResponse; onReload: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const left = me.mfaRecoveryCodesRemaining;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCodes((await api<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { body: { code } })).recoveryCodes);
      setAsking(false);
      setCode('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  if (codes) return <div className="mt-5 border-t border-line pt-5"><RecoveryCodes codes={codes} email={me.email} onDone={() => { setCodes(null); void onReload(); }} /></div>;
  return (
    <div className="mt-5 border-t border-line pt-5">
      <h3 className="text-sm font-semibold text-navy">Recovery codes</h3>
      <p className={`mt-1 text-sm ${left <= 2 ? 'text-critical' : 'text-muted'}`}>
        {left === 0 ? 'You have no recovery codes left. Get a new set now, or a lost phone will lock you out.' : `${left} of 10 left. Use one to sign in if you lose your phone.`}
      </p>
      {asking ? (
        <form className="mt-3 flex max-w-md items-end gap-2" onSubmit={submit}>
          <div className="flex-1"><Field label="Code from your authenticator app" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></div>
          <button className="btn-primary" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Get new codes'}</button>
          <button type="button" className="btn-ghost" onClick={() => { setAsking(false); setError(null); }}>Cancel</button>
        </form>
      ) : (
        <button className="btn-secondary mt-3" onClick={() => setAsking(true)}>Get new recovery codes</button>
      )}
      <ErrorBox error={error} />
      {asking ? <p className="mt-2 text-xs text-muted">Your old codes stop working as soon as the new ones are made.</p> : null}
    </div>
  );
}
