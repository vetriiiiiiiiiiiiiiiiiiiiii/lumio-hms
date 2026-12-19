import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { ErrorBox, PageHeader } from '../components/ui';
import { roleLabel, type Hospital } from './Workspace';

interface HospitalDetail {
  id: string; code: string; name: string; status: string; timezone: string; phone: string | null; email: string | null;
  addressLine1: string | null; city: string | null; state: string | null; postalCode: string | null;
}

export function Overview({ hospital }: { hospital: Hospital }) {
  const [detail, setDetail] = useState<HospitalDetail | null>(null);
  const [counts, setCounts] = useState<{ departments?: number; staff?: number }>({});
  const [error, setError] = useState<unknown>(null);
  const can = new Set(hospital.permissions);

  useEffect(() => {
    const perms = new Set(hospital.permissions);
    const base = `/hospitals/${hospital.hospitalId}`;
    setDetail(null);
    setCounts({});
    api<HospitalDetail>(base).then(setDetail).catch(setError);
    if (perms.has('department.read')) api<unknown[]>(`${base}/departments`).then((d) => setCounts((c) => ({ ...c, departments: d.length }))).catch(() => undefined);
    if (perms.has('staff.read')) api<{ total: number }>(`${base}/staff?pageSize=1`).then((s) => setCounts((c) => ({ ...c, staff: s.total }))).catch(() => undefined);
  }, [hospital]);

  return (
    <div className="max-w-5xl">
      <PageHeader title={hospital.name} subtitle={`Code ${hospital.code}`} />
      <ErrorBox error={error} />
      <div className="grid gap-4 md:grid-cols-3">
        {can.has('department.read') ? <Stat label="Departments" value={counts.departments} /> : null}
        {can.has('staff.read') ? <Stat label="Staff members" value={counts.staff} /> : null}
        <Stat label="Your roles here" text={hospital.roles.map(roleLabel).join(', ') || '—'} />
      </div>
      <section className="card mt-4">
        <h2 className="border-b border-line px-5 py-3 font-semibold text-navy">Hospital details</h2>
        <dl className="grid gap-x-8 gap-y-3 p-5 text-sm sm:grid-cols-2">
          <Item label="Status" value={detail?.status} />
          <Item label="Time zone" value={detail?.timezone} />
          <Item label="Phone" value={detail?.phone} />
          <Item label="Email" value={detail?.email} />
          <Item label="Address" value={detail ? [detail.addressLine1, detail.city, detail.state, detail.postalCode].filter(Boolean).join(', ') : undefined} />
        </dl>
      </section>
    </div>
  );
}

function Stat({ label, value, text }: { label: string; value?: number; text?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      {text !== undefined ? <p className="mt-2 text-sm font-medium text-navy">{text}</p> : <p className="mt-1 text-2xl font-semibold text-navy">{value ?? '…'}</p>}
    </div>
  );
}

function Item({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value === undefined ? '…' : value || '—'}</dd>
    </div>
  );
}
