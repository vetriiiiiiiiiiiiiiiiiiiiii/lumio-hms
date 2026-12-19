import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Empty, ErrorBox, fmtDateTime, PageHeader } from '../components/ui';
import type { Hospital } from './Workspace';

interface Entry { id: string; occurredAt: string; actorType: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null; outcome: string; accessVia: string | null; ipAddress: string | null }

export function AuditLog({ hospital }: { hospital: Hospital }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [data, setData] = useState<{ items: Entry[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const q = new URLSearchParams({ page: String(page), pageSize: '50', ...(action ? { action } : {}) });
    api<{ items: Entry[]; total: number; pageSize: number }>(`/hospitals/${hospital.hospitalId}/audit-logs?${q}`).then(setData).catch(setError);
  }, [hospital.hospitalId, page, action]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="max-w-6xl">
      <PageHeader title="Audit log" subtitle="Every sensitive action in this hospital. Entries cannot be edited or deleted."
        actions={<input className="field-input w-56" placeholder="Filter by action, e.g. staff.created" value={action} onChange={(e) => { setPage(1); setAction(e.target.value.trim()); }} />} />
      <ErrorBox error={error} />
      <div className="card overflow-x-auto">
        {data === null ? <div className="h-40 animate-pulse" /> : data.items.length === 0 ? <Empty title="No matching entries" /> : (
          <table className="data">
            <thead><tr><th>Time</th><th>Action</th><th>Entity</th><th>Actor</th><th>Outcome</th></tr></thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap text-muted">{fmtDateTime(e.occurredAt)}</td>
                  <td className="font-mono text-xs text-navy">{e.action}</td>
                  <td className="text-xs">{e.entityType}<span className="block font-mono text-muted">{e.entityId?.slice(0, 8)}</span></td>
                  <td className="text-xs">{e.actorType}<span className="block font-mono text-muted">{e.actorUserId?.slice(0, 8) ?? '—'}{e.accessVia ? ` · ${e.accessVia}` : ''}</span></td>
                  <td><span className={`badge ${e.outcome === 'SUCCESS' ? 'bg-success/10 text-success' : 'bg-critical/10 text-critical'}`}>{e.outcome}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {pages > 1 ? (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <button className="btn-secondary h-8" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="text-muted">Page {page} of {pages}</span>
          <button className="btn-secondary h-8" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      ) : null}
    </div>
  );
}
