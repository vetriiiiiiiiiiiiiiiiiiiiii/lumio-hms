import { FEATURES } from '../../lib/features';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, Modal, PageHeader, Select, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

const CHANNELS = ['PORTAL', 'EMAIL', 'SMS', 'WHATSAPP', ...(FEATURES.voiceReceptionist ? ['VOICE'] : [])];

interface Delivery { id: string; channel: string; status: string; destination: string | null; attempts: number; lastError: string | null; sentAt: string | null; nextAttemptAt: string | null; eventType: string; patient: string; createdAt: string }
interface Log { providers: Record<string, boolean>; counts: Array<{ channel: string; status: string; count: number }>; items: Delivery[] }
interface Tpl { eventType: string; default: { title: string; body: string }; overrides: Array<{ id: string; scope: 'hospital' | 'platform'; channel: string; subject: string | null; body: string; providerTemplateId?: string | null; providerLanguage?: string | null; providerParams?: string[]; isActive: boolean; updatedAt: string }> }

const STATUS_STYLE: Record<string, string> = { SENT: 'bg-success/10 text-success', PENDING: 'bg-canvas text-ink', SENDING: 'bg-canvas text-ink', FAILED: 'bg-critical/10 text-critical', SKIPPED: 'bg-warning/10 text-warning' };
const PLACEHOLDERS = ['patientFirstName', 'hospitalName', 'hospitalPhone', 'reference', 'date', 'time', 'doctorName', 'tokenNumber', 'amount', 'portalUrl'];

/** Patient messages: what was sent on which channel, failures to retry, and this hospital's wording. */
export function Messages({ hospital }: { hospital: Hospital }) {
  const [tab, setTab] = useState<'log' | 'templates'>('log');
  return (
    <div className="max-w-6xl">
      <PageHeader title="Patient messages" subtitle="Messages never contain clinical details; they point patients to the signed-in portal." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'log', label: 'Delivery log' }, { id: 'templates', label: 'Wording' }]} />
      {tab === 'log' ? <DeliveryLog hospital={hospital} /> : <Templates hospital={hospital} />}
    </div>
  );
}

function DeliveryLog({ hospital }: { hospital: Hospital }) {
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [log, setLog] = useState<Log | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/notifications`;
  const load = useCallback(() => api<Log>(`${base}/deliveries?limit=200${status ? `&status=${status}` : ''}${channel ? `&channel=${channel}` : ''}`).then(setLog).catch(act.setError), [base, status, channel]);
  useEffect(() => { void load(); }, [load]);
  const total = (ch: string, st?: string) => (log?.counts ?? []).filter((c) => c.channel === ch && (!st || c.status === st)).reduce((a, c) => a + c.count, 0);
  return (
    <div className="space-y-4">
      <ErrorBox error={act.error} />
      {log ? (
        <div className={`grid grid-cols-2 gap-3 ${FEATURES.voiceReceptionist ? 'md:grid-cols-5' : 'md:grid-cols-4'}`}>
          {CHANNELS.map((ch) => (
            <div key={ch} className="card p-3 text-sm">
              <p className="font-medium">{ch === 'VOICE' ? 'Reminder calls' : titleCase(ch)}</p>
              <p className="text-xs text-muted">{ch === 'PORTAL' ? 'Always on' : log.providers[ch] ? 'Connected' : 'Not connected'}</p>
              <p className="mt-1 text-xs">{total(ch, 'SENT')} sent · {total(ch, 'FAILED')} failed · {total(ch, 'SKIPPED')} skipped</p>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex gap-2">
        <select className="field-input w-40" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['SENT', 'PENDING', 'FAILED', 'SKIPPED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
        <select className="field-input w-40" aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">All channels</option>{CHANNELS.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
      </div>
      <div className="card overflow-hidden">
        {!log ? <div className="h-24 animate-pulse" /> : log.items.length === 0 ? <Empty title="No messages yet" /> : (
          <table className="data"><thead><tr><th>When</th><th>Message</th><th>Channel</th><th>Status</th><th /></tr></thead>
            <tbody>{log.items.map((d) => (
              <tr key={d.id}>
                <td className="text-xs">{fmtDateTime(d.createdAt)}</td>
                <td className="text-sm">{titleCase(d.eventType.replace(/\./g, ' '))}<span className="block text-xs text-muted">{d.patient}{d.destination ? ` · ${d.destination}` : ''}</span></td>
                <td className="text-sm">{titleCase(d.channel)}</td>
                <td><span className={`badge ${STATUS_STYLE[d.status] ?? ''}`}>{titleCase(d.status)}</span>{d.lastError ? <span className="block max-w-xs text-xs text-muted">{d.lastError}</span> : null}{d.nextAttemptAt ? <span className="block text-xs text-muted">next try {fmtDateTime(d.nextAttemptAt)}</span> : null}</td>
                <td className="text-right">{d.status === 'FAILED' ? <button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => void act.run(async () => { await api(`${base}/deliveries/${d.id}/retry`, { body: {} }); await load(); })}>Retry</button> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
    </div>
  );
}

function Templates({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<Tpl[] | null>(null);
  const [editing, setEditing] = useState<{ eventType: string; channel: string; subject: string; body: string; providerTemplateId: string; providerLanguage: string; providerParams: string } | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/notifications/templates`;
  const load = useCallback(() => api<Tpl[]>(base).then(setRows).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);
  const open = (t: Tpl, channel = 'PORTAL') => {
    const o = t.overrides.find((x) => x.scope === 'hospital' && x.channel === channel);
    setEditing({ eventType: t.eventType, channel, subject: o?.subject ?? t.default.title, body: o?.body ?? t.default.body, providerTemplateId: o?.providerTemplateId ?? '', providerLanguage: o?.providerLanguage ?? '', providerParams: (o?.providerParams ?? []).join(', ') });
  };
  return (
    <div className="space-y-3">
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        {!rows ? <div className="h-24 animate-pulse" /> : (
          <table className="data"><thead><tr><th>Event</th><th>Wording</th><th /></tr></thead>
            <tbody>{rows.map((t) => {
              const mine = t.overrides.filter((o) => o.scope === 'hospital');
              return (
                <tr key={t.eventType}>
                  <td className="text-sm font-medium">{titleCase(t.eventType.replace(/[._]/g, ' '))}</td>
                  <td className="text-sm"><b>{t.default.title}</b><span className="block text-xs text-muted">{t.default.body}</span>{mine.map((o) => <span key={o.id} className="mt-1 block text-xs"><span className="badge bg-primary-subtle text-primary">{titleCase(o.channel)} override</span> {o.subject ? `${o.subject} — ` : ''}{o.body} <button className="text-critical" onClick={() => void act.run(async () => { await api(`${base}/${o.id}`, { method: 'DELETE' }); await load(); })}>Remove</button></span>)}</td>
                  <td className="text-right"><button className="btn-secondary h-8 px-3 text-xs" onClick={() => open(t)}>Change</button></td>
                </tr>
              );
            })}</tbody></table>
        )}
      </div>
      {editing ? (
        <Modal title={`Wording: ${titleCase(editing.eventType.replace(/[._]/g, ' '))}`} onClose={() => setEditing(null)}>
          <ErrorBox error={act.error} />
          <div className="space-y-3">
            <Select label="Channel" value={editing.channel} onChange={(e) => { const t = rows!.find((r) => r.eventType === editing.eventType)!; open(t, e.target.value); }}>
              {['PORTAL', 'EMAIL', 'SMS', 'WHATSAPP'].map((c) => <option key={c} value={c}>{c === 'PORTAL' ? 'Portal (and email by default)' : titleCase(c)}</option>)}
            </Select>
            {editing.channel !== 'SMS' && editing.channel !== 'WHATSAPP' ? <label className="block text-sm"><span className="mb-1 block font-medium">Title / subject</span><input className="field-input" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} /></label> : null}
            <label className="block text-sm"><span className="mb-1 block font-medium">Message</span><textarea className="field-input" rows={4} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} /></label>
            <p className="text-xs text-muted">You can use: {PLACEHOLDERS.map((p) => `{{${p}}}`).join(' ')}. Clinical details are not available to templates.</p>
            {editing.channel === 'SMS' || editing.channel === 'WHATSAPP' ? (
              <div className="space-y-3 rounded-md border border-line p-3">
                <p className="text-xs text-muted">{editing.channel === 'SMS' ? 'In India an SMS is delivered only from a DLT-registered template. Enter the MSG91 template id; nothing is sent without it.' : 'WhatsApp only delivers templates approved by Meta. Enter the approved template name and language; nothing is sent without it.'}</p>
                <label className="block text-sm"><span className="mb-1 block font-medium">{editing.channel === 'SMS' ? 'MSG91 template id' : 'WhatsApp template name'}</span><input className="field-input font-mono" value={editing.providerTemplateId} onChange={(e) => setEditing({ ...editing, providerTemplateId: e.target.value })} /></label>
                {editing.channel === 'WHATSAPP' ? <label className="block text-sm"><span className="mb-1 block font-medium">Language code</span><input className="field-input font-mono" placeholder="en, ta" value={editing.providerLanguage} onChange={(e) => setEditing({ ...editing, providerLanguage: e.target.value })} /></label> : null}
                <label className="block text-sm"><span className="mb-1 block font-medium">Values for the template’s variables, in order</span><input className="field-input font-mono" placeholder="patientFirstName, hospitalName, reference" value={editing.providerParams} onChange={(e) => setEditing({ ...editing, providerParams: e.target.value })} /></label>
              </div>
            ) : null}
            <div className="flex justify-end"><button className="btn-primary" disabled={act.busy} onClick={() => void act.run(async () => { await api(base, { method: 'PUT', body: { eventType: editing.eventType, channel: editing.channel, subject: editing.channel === 'SMS' || editing.channel === 'WHATSAPP' ? undefined : editing.subject, body: editing.body, ...(editing.channel === 'SMS' || editing.channel === 'WHATSAPP' ? { providerTemplateId: editing.providerTemplateId.trim() || undefined, providerLanguage: editing.providerLanguage.trim() || undefined, providerParams: editing.providerParams.split(',').map((x) => x.trim()).filter(Boolean) } : {}) } }); setEditing(null); await load(); })}>Save</button></div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
