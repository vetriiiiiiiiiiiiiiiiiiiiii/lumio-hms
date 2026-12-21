import { FEATURES } from '../../lib/features';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useLiveRefresh } from '../../lib/live';
import { Empty, ErrorBox, PageHeader, titleCase } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface Dash {
  range: { from: string; to: string; timeZone: string; departmentId: string | null };
  notFilteredByDepartment: string[];
  patients: { newRegistrations: number; patientsSeen: number; registeredHereTotal: number };
  appointments: { total: number; byStatus: Record<string, number>; bySource: Record<string, number>; completed: number; cancelled: number; noShows: number; noShowRatePct: number; cancellationRatePct: number; consultationsCompleted: number; walkInVisitsWithoutAppointment: number };
  departments: Array<{ departmentId: string; name: string; appointments: number; visits: number; completedVisits: number; admissions: number }>;
  revenue: { collected: number; refunded: number; net: number; byMethod: Array<{ method: string; count: number; amount: number }>; invoicesFinalized: number; invoiced: number; discounts: number; outstanding: number; outstandingInvoices: number };
  pharmacy: { sales: number; prescriptionsDispensed: number; lowStockMedicines: number; batchesExpiringIn90Days: number; expiredBatchesInStock: number };
  lab: { testsReleased: number; averageTurnaroundHours: number | null; medianTurnaroundHours: number | null; testsInProgress: number };
  radiology: { reportsVerified: number; averageTurnaroundHours: number | null; medianTurnaroundHours: number | null; studiesInProgress: number };
  ipd: { beds: number; occupiedBeds: number; occupancyPct: number; currentInpatients: number; admissions: number; discharges: number; averageLengthOfStayDays: number | null };
  voice: { calls: number; bookings: number; bookingConversionPct: number; humanTransferRatePct: number; failedCallRatePct: number };
  daily: Array<{ date: string; appointments: number; visits: number; collected: number }>;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const hrs = (n: number | null) => (n === null ? '—' : `${n} h`);
/** Local calendar day (YYYY-MM-DD) on this computer, matching the hospital's day for local staff. */
const isoDay = (d: Date) => d.toLocaleDateString('en-CA');
const SOURCE: Record<string, string> = { WEB: 'Website', PHONE: 'Phone (reception)', WALK_IN: 'Walk-in', STAFF: 'Staff', AI_CALL: 'AI receptionist' };

/** Hospital dashboard: real figures for a date range, from the reports API. */
export function Dashboard({ hospital }: { hospital: Hospital }) {
  const today = isoDay(new Date());
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 29 * 86_400_000)));
  const [to, setTo] = useState(today);
  const [departmentId, setDepartmentId] = useState('');
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const [d, setD] = useState<Dash | null>(null);
  const [error, setError] = useState<unknown>(null);
  const base = `/hospitals/${hospital.hospitalId}`;

  const load = useCallback(() => {
    const q = new URLSearchParams({ from, to, ...(departmentId ? { departmentId } : {}) });
    return api<Dash>(`${base}/reports/dashboard?${q}`).then((r) => { setD(r); setError(null); }).catch(setError);
  }, [base, from, to, departmentId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (hospital.permissions.includes('department.read')) api<Array<{ id: string; name: string }>>(`${base}/departments`).then(setDepartments).catch(() => undefined);
  }, [base]);
  useLiveRefresh(['appointments', 'billing', 'ipd', 'lab', 'radiology'], load);

  const preset = (days: number) => { setTo(today); setFrom(isoDay(new Date(Date.now() - (days - 1) * 86_400_000))); };
  const maxDaily = Math.max(1, ...(d?.daily ?? []).map((x) => x.appointments));
  const maxPaid = Math.max(1, ...(d?.daily ?? []).map((x) => x.collected));
  const filtered = (key: string) => d?.notFilteredByDepartment.includes(key);

  return (
    <div className="max-w-6xl">
      <PageHeader title="Dashboard" subtitle={d ? `${d.range.from} to ${d.range.to} · ${d.range.timeZone}` : 'Loading…'} />
      <div className="card mb-4 flex flex-wrap items-end gap-3 p-3 text-sm">
        <label className="block"><span className="mb-1 block text-xs text-muted">From</span><input type="date" className="field-input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block text-xs text-muted">To</span><input type="date" className="field-input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        {departments.length ? (
          <label className="block"><span className="mb-1 block text-xs text-muted">Department</span>
            <select className="field-input w-56" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}><option value="">All departments</option>{departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </label>
        ) : null}
        <div className="flex gap-1">{[[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']].map(([n, l]) => <button key={l} className="btn-ghost h-9 px-3 text-xs" onClick={() => preset(n as number)}>{l}</button>)}</div>
      </div>
      <ErrorBox error={error} />
      {!d ? <div className="card h-64 animate-pulse" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Appointments" value={d.appointments.total} note={`${d.appointments.completed} completed · ${d.appointments.cancelled} cancelled · ${d.appointments.noShows} no-show`} />
            <Tile label="Consultations completed" value={d.appointments.consultationsCompleted} note={`${d.appointments.walkInVisitsWithoutAppointment} walk-in visits without booking`} />
            <Tile label="Collected (net)" value={inr(d.revenue.net)} note={`${inr(d.revenue.collected)} in · ${inr(d.revenue.refunded)} refunded`} />
            <Tile label="Outstanding" value={inr(d.revenue.outstanding)} note={`${d.revenue.outstandingInvoices} invoices, all dates`} warn={d.revenue.outstanding > 0} />
            <Tile label="New registrations" value={d.patients.newRegistrations} note={`${d.patients.patientsSeen} patients seen${filtered('patients.newRegistrations') ? ' · registrations: whole hospital' : ''}`} />
            <Tile label="Bed occupancy" value={`${d.ipd.occupancyPct}%`} note={`${d.ipd.occupiedBeds} of ${d.ipd.beds} beds · ${d.ipd.currentInpatients} inpatients`} />
            <Tile label="No-show rate" value={`${d.appointments.noShowRatePct}%`} note={`Cancellation rate ${d.appointments.cancellationRatePct}%`} />
            {FEATURES.voiceReceptionist ? <Tile label="AI receptionist calls" value={d.voice.calls} note={d.voice.calls ? `${d.voice.bookingConversionPct}% booked · ${d.voice.humanTransferRatePct}% to staff` : 'No calls in this range'} /> : null}
          </div>

          <section className="card p-4">
            <h2 className="mb-3 font-semibold text-navy">Day by day</h2>
            {d.daily.every((x) => x.appointments === 0 && x.collected === 0) ? <p className="text-sm text-muted">No appointments or payments in this range.</p> : (
              <div className="overflow-x-auto">
                <div className="flex min-w-full items-end gap-[3px]" style={{ height: 120 }} role="img" aria-label="Appointments per day">
                  {d.daily.map((x) => (
                    <div key={x.date} className="flex flex-1 flex-col justify-end" title={`${x.date}: ${x.appointments} appointments, ${x.visits} visits, ${inr(x.collected)} collected`}>
                      <div className="rounded-t bg-primary/80" style={{ height: `${(x.appointments / maxDaily) * 110}px`, minHeight: x.appointments ? 2 : 0 }} />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex min-w-full items-start gap-[3px]" style={{ height: 50 }} role="img" aria-label="Money collected per day">
                  {d.daily.map((x) => <div key={x.date} className="flex-1"><div className="rounded-b bg-navy/50" style={{ height: `${(x.collected / maxPaid) * 46}px` }} /></div>)}
                </div>
                <div className="mt-1 flex justify-between text-xs text-muted"><span>{d.daily[0]?.date}</span><span>Bars: appointments (top) and money collected (bottom). Hover for figures.</span><span>{d.daily.at(-1)?.date}</span></div>
              </div>
            )}
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="card overflow-hidden">
              <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Departments</h2>
              {d.departments.length === 0 ? <Empty title="No activity" /> : (
                <table className="data"><thead><tr><th>Department</th><th className="text-right">Appointments</th><th className="text-right">Visits</th><th className="text-right">Completed</th><th className="text-right">Admissions</th></tr></thead>
                  <tbody>{d.departments.map((x) => <tr key={x.departmentId}><td>{x.name}</td><td className="text-right">{x.appointments}</td><td className="text-right">{x.visits}</td><td className="text-right">{x.completedVisits}</td><td className="text-right">{x.admissions}</td></tr>)}</tbody></table>
              )}
            </section>
            <section className="card overflow-hidden">
              <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">How appointments were booked</h2>
              {Object.keys(d.appointments.bySource).length === 0 ? <Empty title="No appointments" /> : (
                <table className="data"><tbody>{Object.entries(d.appointments.bySource).sort((a, b) => b[1] - a[1]).map(([k, v]) => <tr key={k}><td>{SOURCE[k] ?? titleCase(k)}</td><td className="text-right">{v}</td><td className="w-1/2"><div className="h-2 rounded bg-primary/70" style={{ width: `${(v / Math.max(1, d.appointments.total)) * 100}%` }} /></td></tr>)}</tbody></table>
              )}
            </section>
            <section className="card overflow-hidden">
              <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Billing</h2>
              <table className="data"><tbody>
                <Row label="Invoices finalized" value={`${d.revenue.invoicesFinalized} · ${inr(d.revenue.invoiced)}`} />
                <Row label="Discounts given" value={inr(d.revenue.discounts)} />
                {d.revenue.byMethod.map((m) => <Row key={m.method} label={`Paid by ${titleCase(m.method)}`} value={`${m.count} · ${inr(m.amount)}`} />)}
                <Row label="Pharmacy sales (invoiced)" value={inr(d.pharmacy.sales)} />
              </tbody></table>
            </section>
            <section className="card overflow-hidden">
              <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Diagnostics, pharmacy and wards</h2>
              <table className="data"><tbody>
                <Row label="Lab tests released" value={`${d.lab.testsReleased} · median ${hrs(d.lab.medianTurnaroundHours)} · average ${hrs(d.lab.averageTurnaroundHours)}`} />
                <Row label="Lab tests in progress (now)" value={d.lab.testsInProgress} />
                <Row label="Imaging reports verified" value={`${d.radiology.reportsVerified} · median ${hrs(d.radiology.medianTurnaroundHours)}`} />
                <Row label="Imaging in progress (now)" value={d.radiology.studiesInProgress} />
                <Row label="Prescriptions dispensed" value={d.pharmacy.prescriptionsDispensed} />
                <Row label="Low-stock medicines (now)" value={d.pharmacy.lowStockMedicines} warn={d.pharmacy.lowStockMedicines > 0} />
                <Row label="Batches expiring in 90 days" value={d.pharmacy.batchesExpiringIn90Days} warn={d.pharmacy.batchesExpiringIn90Days > 0} />
                <Row label="Expired batches still in stock" value={d.pharmacy.expiredBatchesInStock} warn={d.pharmacy.expiredBatchesInStock > 0} />
                <Row label="Admissions · discharges" value={`${d.ipd.admissions} · ${d.ipd.discharges}`} />
                <Row label="Average length of stay" value={d.ipd.averageLengthOfStayDays === null ? '—' : `${d.ipd.averageLengthOfStayDays} days`} />
              </tbody></table>
            </section>
          </div>
          {d.notFilteredByDepartment.length ? <p className="text-xs text-muted">Not narrowed to the department: new registrations, pharmacy, beds{FEATURES.voiceReceptionist ? ' and AI calls' : ''} (they are not recorded per department).</p> : null}
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, note, warn }: { label: string; value: number | string; note?: string; warn?: boolean }) {
  return (
    <div className="card p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${warn ? 'text-warning' : 'text-navy'}`}>{value}</p>
      {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

function Row({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return <tr><td className="text-sm">{label}</td><td className={`text-right text-sm ${warn ? 'font-medium text-warning' : ''}`}>{value}</td></tr>;
}
