import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useLiveRefresh } from '../../lib/live';
import { Empty, ErrorBox, Field, fmtDateTime, Modal, PageHeader, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface Config {
  enabled: boolean; phoneNumber: string | null; languages: string[]; workingHours: Array<{ day: number; open: string; close: string }>; transferNumber: string | null; emergencyNumber: string; greeting: string | null;
  recordCalls: boolean; keepTranscripts: boolean; transcriptRetentionDays: number; recordingRetentionDays: number; outboundRemindersEnabled: boolean;
  connection?: { telephonyProvider: string; bridgeConfigured: boolean; connected: boolean };
}
interface Faq { id: string; language: string; question: string; answer: string; isActive: boolean }
interface CallRow { id: string; callNumber: string; direction: string; caller: string | null; language: string; status: string; outcome: string | null; patient: string | null; startedAt: string; durationSeconds: number | null; toolCalls: number; transferred: boolean }
interface Analytics { totalCalls: number; inbound: number; outbound: number; bookingConversionPct: number; transferRatePct: number; failedRatePct: number; emergencies: number; averageDurationSeconds: number; totalMinutes: number; totalCostRupees: number; toolCalls: number; toolFailures: number; outcomes: Record<string, number> }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
type Tab = 'overview' | 'calls' | 'settings' | 'faqs';

/** The AI telephone receptionist: whether it is connected, what it did, and how it should behave. */
export function VoiceAgent({ hospital }: { hospital: Hospital }) {
  const canManage = hospital.permissions.includes('voice_agent.manage');
  const [tab, setTab] = useState<Tab>('overview');
  const tabs: Array<{ id: Tab; label: string }> = [{ id: 'overview', label: 'Overview' }, { id: 'calls', label: 'Calls' }];
  if (canManage) tabs.push({ id: 'settings', label: 'Settings' }, { id: 'faqs', label: 'Answers (FAQ)' });
  return (
    <div className="max-w-6xl">
      <PageHeader title="AI receptionist" subtitle="Books appointments by phone through the same engine as the website and reception. It never gives medical advice." />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'overview' ? <Overview hospital={hospital} /> : tab === 'calls' ? <Calls hospital={hospital} /> : tab === 'settings' ? <Settings hospital={hospital} /> : <Faqs hospital={hospital} />}
    </div>
  );
}

function Overview({ hospital }: { hospital: Hospital }) {
  const [a, setA] = useState<Analytics | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}/voice`;
  const load = useCallback(() => api<Analytics>(`${base}/analytics`).then(setA).catch(setError), [base]);
  useEffect(() => {
    void load();
    if (hospital.permissions.includes('voice_agent.manage')) api<Config>(`${base}/config`).then(setCfg).catch(() => undefined);
  }, [load]);
  useLiveRefresh(['voice'], load);
  const tile = (label: string, value: string, note?: string) => <div className="card p-3"><p className="text-xs text-muted">{label}</p><p className="text-xl font-semibold text-navy">{value}</p>{note ? <p className="text-xs text-muted">{note}</p> : null}</div>;
  return (
    <div className="space-y-4">
      <ErrorBox error={error} />
      {cfg?.connection && !cfg.connection.connected ? (
        <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
          <b>Not connected to the phone line yet.</b> Calls reach the AI receptionist only after a telephony provider (Exotel or Knowlarity) and the voice bridge are set up on the server. Settings and answers can be prepared now.
          <span className="block text-xs text-muted">Telephony provider: {cfg.connection.telephonyProvider === 'none' ? 'none' : cfg.connection.telephonyProvider} · voice bridge {cfg.connection.bridgeConfigured ? 'configured' : 'not configured'} · AI receptionist {cfg.enabled ? 'on' : 'off'}</span>
        </div>
      ) : null}
      {!a ? <div className="h-24 animate-pulse" /> : a.totalCalls === 0 ? <Empty title="No calls yet" body="Figures appear here from real calls once the phone line is connected." /> : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {tile('Calls', String(a.totalCalls), `${a.inbound} in · ${a.outbound} out`)}
          {tile('Booking conversion', `${a.bookingConversionPct}%`, `${a.outcomes.BOOKED ?? 0} booked`)}
          {tile('Handed to staff', `${a.transferRatePct}%`, `${a.emergencies} emergencies`)}
          {tile('Failed calls', `${a.failedRatePct}%`, `${a.toolFailures} tool errors of ${a.toolCalls}`)}
          {tile('Average length', `${Math.floor(a.averageDurationSeconds / 60)}m ${a.averageDurationSeconds % 60}s`, `${a.totalMinutes} minutes in all`)}
          {tile('Cost', `₹${a.totalCostRupees.toLocaleString('en-IN')}`, 'as reported by the provider')}
        </div>
      )}
    </div>
  );
}

function Calls({ hospital }: { hospital: Hospital }) {
  const [outcome, setOutcome] = useState('');
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}/voice`;
  const load = useCallback(() => api<CallRow[]>(`${base}/calls${outcome ? `?outcome=${outcome}` : ''}`).then(setRows).catch(setError), [base, outcome]);
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(['voice'], load);
  return (
    <>
      <select className="field-input mb-3 w-56" aria-label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
        <option value="">All outcomes</option>{['BOOKED', 'RESCHEDULED', 'CANCELLED', 'INFORMATION', 'TRANSFERRED', 'EMERGENCY_ESCALATED', 'NO_ACTION', 'FAILED'].map((o) => <option key={o} value={o}>{titleCase(o)}</option>)}
      </select>
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-24 animate-pulse" /> : rows.length === 0 ? <Empty title="No calls" /> : (
          <table className="data"><thead><tr><th>Call</th><th>Caller</th><th>Outcome</th><th>Length</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td className="text-sm"><span className="font-mono">{r.callNumber}</span><span className="block text-xs text-muted">{fmtDateTime(r.startedAt)} · {r.direction === 'INBOUND' ? 'incoming' : 'outgoing'} · {r.language === 'ta' ? 'Tamil' : 'English'}</span></td>
                <td className="text-sm">{r.caller ?? '—'}{r.patient ? <span className="block text-xs text-muted">{r.patient}</span> : null}</td>
                <td><span className={`badge ${r.outcome === 'EMERGENCY_ESCALATED' || r.outcome === 'FAILED' ? 'bg-critical/10 text-critical' : r.outcome === 'BOOKED' ? 'bg-success/10 text-success' : 'bg-canvas text-ink'}`}>{r.outcome ? titleCase(r.outcome) : titleCase(r.status)}</span></td>
                <td className="text-sm">{r.durationSeconds !== null ? `${Math.floor(r.durationSeconds / 60)}:${String(r.durationSeconds % 60).padStart(2, '0')}` : '—'}</td>
                <td className="text-right"><button className="btn-secondary h-8 px-3 text-xs" onClick={() => setOpen(r.id)}>Details</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {open ? <CallModal hospital={hospital} id={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

interface CallDetail { callNumber: string; status: string; outcome: string | null; events: Array<{ type: string; at: string }>; tools: Array<{ tool: string; status: string; errorCode: string | null; durationMs: number; at: string }>; transfers: Array<{ reason: string; at: string }>; consents: Array<{ type: string; granted: boolean }>; transcript: Array<{ seq: number; speaker: string; text: string }> }

function CallModal({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [c, setC] = useState<CallDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<CallDetail>(`/hospitals/${hospital.hospitalId}/voice/calls/${id}`).then(setC).catch(setError); }, [id]);
  return (
    <Modal wide title={c ? `Call ${c.callNumber}` : 'Call'} onClose={onClose}>
      <ErrorBox error={error} />
      {!c ? <div className="h-24 animate-pulse" /> : (
        <div className="space-y-4 text-sm">
          <p>{titleCase(c.status)}{c.outcome ? ` · ${titleCase(c.outcome)}` : ''}{c.transfers.length ? ` · handed over (${c.transfers.map((t) => titleCase(t.reason)).join(', ')})` : ''}</p>
          <div><p className="mb-1 font-medium">What the AI did</p>
            {c.tools.length === 0 ? <p className="text-muted">No actions.</p> : <ul className="space-y-0.5">{c.tools.map((t, i) => <li key={i} className="flex justify-between"><span><span className="font-mono text-xs">{t.tool}</span> {t.status === 'SUCCEEDED' ? '' : <span className="text-critical">{titleCase(t.status)} {t.errorCode}</span>}</span><span className="text-xs text-muted">{fmtDateTime(t.at)} · {t.durationMs} ms</span></li>)}</ul>}
          </div>
          <div><p className="mb-1 font-medium">Events</p><ul className="text-xs text-muted">{c.events.map((e, i) => <li key={i}>{fmtDateTime(e.at)} · {e.type}</li>)}</ul></div>
          <div><p className="mb-1 font-medium">Transcript</p>{c.transcript.length ? <ul className="space-y-1">{c.transcript.map((t) => <li key={t.seq}><b className="text-xs uppercase text-muted">{t.speaker}</b> {t.text}</li>)}</ul> : <p className="text-muted">Not kept for this call (off, or the caller did not agree).</p>}</div>
        </div>
      )}
    </Modal>
  );
}

function Settings({ hospital }: { hospital: Hospital }) {
  const [cfg, setCfg] = useState<Config | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/voice/config`;
  useEffect(() => { api<Config>(base).then(setCfg).catch(act.setError); }, [base]);
  if (!cfg) return <><ErrorBox error={act.error} /><div className="h-24 animate-pulse" /></>;
  const set = (patch: Partial<Config>) => setCfg({ ...cfg, ...patch });
  const save = () => act.run(async () => {
    const { connection: _c, ...body } = cfg;
    setCfg({ ...(await api<Config>(base, { method: 'PUT', body: { ...body, phoneNumber: body.phoneNumber || null, transferNumber: body.transferNumber || null, greeting: body.greeting || null } })), connection: cfg.connection });
  });
  const hours = (day: number) => cfg.workingHours.find((h) => h.day === day);
  const setHours = (day: number, open: string, close: string, on: boolean) => set({ workingHours: [...cfg.workingHours.filter((h) => h.day !== day), ...(on ? [{ day, open, close }] : [])].sort((a, b) => a.day - b.day) });
  return (
    <div className="card space-y-4 p-4 text-sm">
      <ErrorBox error={act.error} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> <b>AI receptionist on</b> <span className="text-muted">(needs a transfer number)</span></label>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Field label="Hospital phone number (+91…)" value={cfg.phoneNumber ?? ''} onChange={(e) => set({ phoneNumber: e.target.value })} />
        <Field label="Transfer to reception (+91…)" value={cfg.transferNumber ?? ''} onChange={(e) => set({ transferNumber: e.target.value })} />
        <Field label="Emergency number to tell callers" value={cfg.emergencyNumber} onChange={(e) => set({ emergencyNumber: e.target.value })} />
      </div>
      <div><p className="mb-1 font-medium">Languages</p>{[['en', 'English'], ['ta', 'Tamil']].map(([v, l]) => <label key={v} className="mr-4 inline-flex items-center gap-2"><input type="checkbox" checked={cfg.languages.includes(v!)} onChange={(e) => set({ languages: e.target.checked ? [...cfg.languages, v!] : cfg.languages.filter((x) => x !== v) })} /> {l}</label>)}</div>
      <div><p className="mb-1 font-medium">Hours the AI tells callers</p>
        <div className="grid grid-cols-1 gap-1 md:grid-cols-2">{DAYS.map((d, i) => { const h = hours(i); return (
          <div key={d} className="flex items-center gap-2"><label className="flex w-16 items-center gap-1"><input type="checkbox" checked={Boolean(h)} onChange={(e) => setHours(i, h?.open ?? '08:00', h?.close ?? '20:00', e.target.checked)} /> {d}</label>
            {h ? <><input className="field-input w-24" aria-label={`${d} opens`} value={h.open} onChange={(e) => setHours(i, e.target.value, h.close, true)} /> – <input className="field-input w-24" aria-label={`${d} closes`} value={h.close} onChange={(e) => setHours(i, h.open, e.target.value, true)} /></> : <span className="text-muted">closed</span>}</div>
        ); })}</div>
      </div>
      <Field label="Greeting (optional; must say it is an AI)" value={cfg.greeting ?? ''} onChange={(e) => set({ greeting: e.target.value })} />
      <div className="space-y-1">
        <label className="flex items-center gap-2"><input type="checkbox" checked={cfg.outboundRemindersEnabled} onChange={(e) => set({ outboundRemindersEnabled: e.target.checked })} /> Reminder calls to patients who agreed to calls</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={cfg.keepTranscripts} onChange={(e) => set({ keepTranscripts: e.target.checked })} /> Keep transcripts when the caller agrees, for <input type="number" min={1} max={365} className="field-input w-20" value={cfg.transcriptRetentionDays} onChange={(e) => set({ transcriptRetentionDays: Number(e.target.value) })} /> days</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={cfg.recordCalls} onChange={(e) => set({ recordCalls: e.target.checked })} /> Record calls when the caller agrees, for <input type="number" min={1} max={365} className="field-input w-20" value={cfg.recordingRetentionDays} onChange={(e) => set({ recordingRetentionDays: Number(e.target.value) })} /> days</label>
      </div>
      <div className="flex justify-end"><button className="btn-primary" disabled={act.busy} onClick={() => void save()}>{act.busy ? 'Saving…' : 'Save settings'}</button></div>
    </div>
  );
}

function Faqs({ hospital }: { hospital: Hospital }) {
  const [rows, setRows] = useState<Faq[] | null>(null);
  const [f, setF] = useState({ language: 'en', question: '', answer: '' });
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}/voice/faqs`;
  const load = useCallback(() => api<Faq[]>(base).then(setRows).catch(act.setError), [base]);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="space-y-3">
      <ErrorBox error={act.error} />
      <div className="card grid grid-cols-1 gap-2 p-3 md:grid-cols-6">
        <select className="field-input" aria-label="Language" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}><option value="en">English</option><option value="ta">Tamil</option></select>
        <div className="md:col-span-2"><input className="field-input" placeholder="Question" aria-label="Question" value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} /></div>
        <div className="md:col-span-2"><input className="field-input" placeholder="Answer the AI may give" aria-label="Answer" value={f.answer} onChange={(e) => setF({ ...f, answer: e.target.value })} /></div>
        <button className="btn-primary" disabled={act.busy || f.question.length < 5 || f.answer.length < 5} onClick={() => void act.run(async () => { await api(base, { body: f }); setF({ ...f, question: '', answer: '' }); await load(); })}>Add</button>
      </div>
      <p className="text-xs text-muted">Answers are for practical questions (hours, parking, visiting). Do not add medical advice; the AI must not give it.</p>
      <div className="card overflow-hidden">
        {!rows ? <div className="h-16 animate-pulse" /> : rows.length === 0 ? <Empty title="No answers yet" /> : (
          <table className="data"><tbody>{rows.map((r) => (
            <tr key={r.id} className={r.isActive ? '' : 'opacity-60'}>
              <td className="text-sm"><b>{r.question}</b><span className="block text-muted">{r.answer}</span></td>
              <td className="text-xs">{r.language === 'ta' ? 'Tamil' : 'English'}</td>
              <td className="text-right"><button className="btn-ghost h-8 px-3 text-xs" onClick={() => void act.run(async () => { await api(`${base}/${r.id}`, { method: 'PATCH', body: { isActive: !r.isActive } }); await load(); })}>{r.isActive ? 'Turn off' : 'Turn on'}</button></td>
            </tr>
          ))}</tbody></table>
        )}
      </div>
    </div>
  );
}
