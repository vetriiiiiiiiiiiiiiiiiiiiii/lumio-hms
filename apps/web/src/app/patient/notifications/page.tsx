'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { SiteHeader } from '@/components/brand';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';
import { usePatient } from '@/lib/patient';

interface Item { id: string; eventType: string; title: string; body: string; link: string | null; hospital: string | null; createdAt: string; readAt: string | null }
interface Pref { channel: 'EMAIL' | 'SMS' | 'WHATSAPP' | 'VOICE'; enabled: boolean; needsConsent: boolean; consented: boolean; providerConnected: boolean; contactOnFile: boolean }

const LABEL: Record<Pref['channel'], string> = { EMAIL: 'Email', SMS: 'Text message (SMS)', WHATSAPP: 'WhatsApp', VOICE: 'Reminder phone calls' };
const when = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(iso));

/** The patient's messages from the hospital, and how they want to be told. */
export default function NotificationsPage() {
  const { profile } = usePatient();
  const [items, setItems] = useState<Item[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [prefs, setPrefs] = useState<Pref[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ unread: number; items: Item[] }>('/patients/me/notifications?limit=50');
      setItems(r.items);
      setUnread(r.unread);
      setPrefs(await api<Pref[]>('/patients/me/notification-preferences'));
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => { if (profile) void load(); }, [profile, load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-secondary">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-navy">Notifications</h1>
          {unread > 0 ? <button className="btn-ghost" disabled={busy} onClick={() => void run(() => api('/patients/me/notifications/read-all', { method: 'POST' }))}>Mark all read ({unread})</button> : null}
        </div>
        <div className="mt-4"><FormError error={error} /></div>
        {items === null ? <div className="card mt-4 h-24 animate-pulse" /> : items.length === 0 ? <p className="mt-6 text-sm text-muted">No messages yet. Bookings, ready reports, medicines and bills will appear here.</p> : (
          <ul className="mt-4 space-y-2">{items.map((n) => (
            <li key={n.id} className={`card p-4 ${n.readAt ? '' : 'border-primary/40'}`}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-medium text-navy">{n.readAt ? null : <span className="mr-2 inline-block h-2 w-2 rounded-full bg-primary align-middle" aria-label="Unread" />}{n.title}</p>
                  <p className="mt-1 text-sm">{n.body}</p>
                  <p className="mt-1 text-xs text-muted">{n.hospital ? `${n.hospital} · ` : ''}{when(n.createdAt)}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {n.link ? <Link href={n.link} className="btn-secondary" onClick={() => { if (!n.readAt) void api(`/patients/me/notifications/${n.id}/read`, { method: 'POST' }); }}>Open</Link> : null}
                  {!n.readAt ? <button className="text-xs text-muted hover:underline" disabled={busy} onClick={() => void run(() => api(`/patients/me/notifications/${n.id}/read`, { method: 'POST' }))}>Mark read</button> : null}
                </div>
              </div>
            </li>
          ))}</ul>
        )}

        <section className="mt-10">
          <h2 className="text-base font-semibold text-navy">How we contact you</h2>
          <p className="mt-1 text-sm text-muted">You always see messages here. Messages never include test results or diagnoses; they ask you to sign in.</p>
          {prefs === null ? <div className="card mt-3 h-24 animate-pulse" /> : (
            <ul className="card mt-3 divide-y divide-line">{prefs.map((p) => (
              <li key={p.channel} className="flex items-center justify-between gap-3 p-4">
                <div>
                  <p className="text-sm font-medium">{LABEL[p.channel]}</p>
                  <p className="text-xs text-muted">
                    {!p.contactOnFile ? (p.channel === 'EMAIL' ? 'No email address on file.' : 'No phone number on file.') : !p.providerConnected ? 'Your hospital has not set this up yet; your choice is saved for when it does.' : p.needsConsent ? 'Turning this on records your consent; turning it off withdraws it.' : 'On by default.'}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={p.enabled} disabled={busy} onChange={(e) => void run(() => api('/patients/me/notification-preferences', { method: 'PUT', body: { preferences: [{ channel: p.channel, enabled: e.target.checked }] } }))} />
                  {p.enabled ? 'On' : 'Off'}
                </label>
              </li>
            ))}</ul>
          )}
        </section>
      </main>
    </>
  );
}
