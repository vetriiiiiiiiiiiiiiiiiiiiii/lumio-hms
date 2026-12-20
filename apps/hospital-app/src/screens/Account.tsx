import { useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api } from '../lib/api';
import { ErrorBox, Field, fieldErrors, fmtDateTime, PageHeader } from '../components/ui';
import { MfaSetup } from './MfaSetup';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { openInBrowser } from '../lib/host';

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
        {me.mfaEnabled ? <PasskeySection /> : null}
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

interface PasskeyRow { id: string; name: string; createdAt: string; lastUsedAt: string | null; backedUp: boolean }

/**
 * Passkeys as a faster second step. Adding one happens in the browser (a passkey belongs to the
 * website's address), after confirming with a current authenticator code.
 */
function PasskeySection() {
  const [rows, setRows] = useState<PasskeyRow[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState('');
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const load = () => api<PasskeyRow[]>('/auth/passkeys').then(setRows).catch(setError);
  useEffect(() => {
    void load();
  }, []);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>('/auth/passkeys/register/start', { body: { code } });
      openInBrowser(url);
      setOpened(true);
      setAsking(false);
      setCode('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: PasskeyRow) {
    if (!window.confirm(`Remove the passkey "${r.name}"? You can still sign in with your authenticator app.`)) return;
    setError(null);
    try {
      await api(`/auth/passkeys/${r.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <div className="mt-5 border-t border-line pt-5">
      <h3 className="text-sm font-semibold text-navy">Passkeys</h3>
      <p className="mt-1 text-sm text-muted">Use your phone, fingerprint, face sign-in or a security key instead of typing a code. Approving a sign-in opens your browser.</p>
      {rows && rows.length ? (
        <ul className="mt-3 divide-y divide-line rounded-md border border-line">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span>
                <span className="font-medium text-ink">{r.name}</span>
                <span className="ml-2 text-muted">added {fmtDateTime(r.createdAt)}{r.lastUsedAt ? ` · last used ${fmtDateTime(r.lastUsedAt)}` : ' · not used yet'}</span>
              </span>
              <button className="btn-ghost text-critical" onClick={() => void remove(r)}>Remove</button>
            </li>
          ))}
        </ul>
      ) : rows ? <p className="mt-2 text-sm text-muted">No passkeys yet.</p> : null}
      {opened ? (
        <p className="mt-3 text-sm text-ink" role="status">
          Finish adding the passkey in your browser, then <button className="text-primary hover:underline" onClick={() => { setOpened(false); void load(); }}>refresh this list</button>.
        </p>
      ) : null}
      {asking ? (
        <form className="mt-3 flex items-end gap-2" onSubmit={start}>
          <Field label="Current authenticator code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required />
          <button className="btn-primary" disabled={busy}>{busy ? 'Opening…' : 'Continue in browser'}</button>
          <button type="button" className="btn-ghost" onClick={() => { setAsking(false); setCode(''); }}>Cancel</button>
        </form>
      ) : (
        <button className="btn-secondary mt-3" onClick={() => setAsking(true)}>Add a passkey</button>
      )}
      <ErrorBox error={error} />
    </div>
  );
}
