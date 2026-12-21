import { FEATURES } from '../../lib/features';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Empty, ErrorBox, fmtDateTime, PageHeader, titleCase } from '../../components/ui';

interface Overview {
  generatedAt: string;
  organizations: number;
  hospitals: Array<{ id: string; code: string; name: string; status: string; city: string | null; organization: string; activeStaff: number; patientsRegistered: number; activeSupportGrants: number; last30Days: { appointmentsBooked: number; visits: number; aiCalls: number; aiMinutes: number; aiCostRupees: number; messagesSent: number; messagesFailed: number } }>;
  users: Record<'staff' | 'patients' | 'platform', { total: number; active: number }>;
  health: { uptimeSeconds: number; databaseLatencyMs: number; errorsLast24h: number; errorsBySource: Record<string, number>; outbox: Record<string, number>; deliveriesLast30Days: Record<string, number> };
}
interface SysError { id: string; occurredAt: string; source: string; code: string; message: string; requestId: string | null }

const uptime = (s: number) => (s >= 86_400 ? `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);

/** Platform health and usage per hospital. Counts only: no patient appears here. */
export function PlatformOverview({ canReadSystem }: { canReadSystem: boolean }) {
  const [o, setO] = useState<Overview | null>(null);
  const [errors, setErrors] = useState<SysError[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    api<Overview>('/platform/overview').then(setO).catch(setError);
    api<SysError[]>('/platform/errors?limit=20').then(setErrors).catch(() => setErrors([]));
  }, []);
  useEffect(() => {
    if (!canReadSystem) return;
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load, canReadSystem]);
  if (!canReadSystem) return <Empty title="Not available" body="Your platform role does not include system health." />;
  return (
    <div className="max-w-6xl">
      <PageHeader title="Platform overview" subtitle={o ? `Updated ${fmtDateTime(o.generatedAt)}` : 'Loading…'} />
      <ErrorBox error={error} />
      {!o ? <div className="card h-48 animate-pulse" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Hospitals" value={o.hospitals.length} note={`${o.hospitals.filter((h) => h.status === 'ACTIVE').length} active · ${o.organizations} organizations`} />
            <Tile label="Staff accounts" value={o.users.staff.active} note={`${o.users.staff.total} in total`} />
            <Tile label="Patient accounts" value={o.users.patients.active} note={`${o.users.patients.total} in total`} />
            <Tile label="Errors (24 h)" value={o.health.errorsLast24h} warn={o.health.errorsLast24h > 0} note={`Database ${o.health.databaseLatencyMs} ms · up ${uptime(o.health.uptimeSeconds)}`} />
          </div>
          <section className="card overflow-hidden">
            <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Hospitals — last 30 days</h2>
            <table className="data"><thead><tr><th>Hospital</th><th className="text-right">Staff</th><th className="text-right">Patients registered</th><th className="text-right">Bookings</th><th className="text-right">Visits</th>{FEATURES.voiceReceptionist ? <><th className="text-right">AI calls</th><th className="text-right">AI cost</th></> : null}<th className="text-right">Messages sent / failed</th><th>Support</th></tr></thead>
              <tbody>{o.hospitals.map((h) => (
                <tr key={h.id}>
                  <td><b className="text-navy">{h.name}</b><span className="block text-xs text-muted">{h.code} · {h.organization}{h.city ? ` · ${h.city}` : ''}</span>{h.status !== 'ACTIVE' ? <span className="badge bg-critical/10 text-critical">{h.status}</span> : null}</td>
                  <td className="text-right">{h.activeStaff}</td><td className="text-right">{h.patientsRegistered}</td><td className="text-right">{h.last30Days.appointmentsBooked}</td><td className="text-right">{h.last30Days.visits}</td>
                  {FEATURES.voiceReceptionist ? <><td className="text-right">{h.last30Days.aiCalls}{h.last30Days.aiMinutes ? <span className="block text-xs text-muted">{h.last30Days.aiMinutes} min</span> : null}</td>
                  <td className="text-right">₹{h.last30Days.aiCostRupees.toLocaleString('en-IN')}</td></> : null}
                  <td className="text-right">{h.last30Days.messagesSent} / <span className={h.last30Days.messagesFailed ? 'text-critical' : ''}>{h.last30Days.messagesFailed}</span></td>
                  <td className="text-xs">{h.activeSupportGrants ? <span className="badge bg-warning/10 text-warning">{h.activeSupportGrants} active</span> : '—'}</td>
                </tr>
              ))}</tbody></table>
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            <section className="card p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Background work</h2>
              <p>Event queue: {Object.entries(o.health.outbox).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(' · ') || 'empty'}</p>
              <p className="mt-1">Patient messages (30 days): {Object.entries(o.health.deliveriesLast30Days).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(' · ') || 'none'}</p>
            </section>
            <section className="card overflow-hidden">
              <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Recent errors</h2>
              {!errors ? <div className="h-16 animate-pulse" /> : errors.length === 0 ? <Empty title="No errors recorded" /> : (
                <ul className="divide-y divide-line text-sm">{errors.map((e) => <li key={e.id} className="px-4 py-2"><span className="font-mono text-xs">{e.code}</span> <span className="text-xs text-muted">{titleCase(e.source)} · {fmtDateTime(e.occurredAt)}{e.requestId ? ` · request ${e.requestId.slice(0, 8)}` : ''}</span><span className="block truncate">{e.message}</span></li>)}</ul>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, note, warn }: { label: string; value: number | string; note?: string; warn?: boolean }) {
  return <div className="card p-3"><p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p><p className={`mt-1 text-2xl font-semibold ${warn ? 'text-critical' : 'text-navy'}`}>{value}</p>{note ? <p className="text-xs text-muted">{note}</p> : null}</div>;
}
