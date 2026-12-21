import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { Paged, PatientSummary } from '../../lib/types';
import { age, ErrorBox, titleCase } from '../../components/ui';
import type { Hospital } from '../Workspace';

const FAMILY: Record<string, string> = { SELF: 'Account holder', SPOUSE: 'Spouse', FATHER: 'Father', MOTHER: 'Mother', SON: 'Son', DAUGHTER: 'Daughter', BROTHER: 'Brother', SISTER: 'Sister', GRANDPARENT: 'Grandparent', GRANDCHILD: 'Grandchild', OTHER: 'Family member' };
/** A search that is a mobile number (10 or more digits). */
const isPhone = (q: string) => /^\+?[\d\s-]+$/.test(q.trim()) && q.replace(/\D/g, '').length >= 10;

/**
 * Search by patient ID, phone, email or name. Debounced; searches are audited by the server.
 * Up to three family members can share one mobile number: a number that matches more than one
 * person asks the receptionist to choose who the patient is.
 */
export function PatientSearch({ hospital, onPick, autoFocus, placeholder }: { hospital: Hospital; onPick: (p: PatientSummary) => void; autoFocus?: boolean; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PatientSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setRows(null);
      return;
    }
    const t = setTimeout(() => {
      api<Paged<PatientSummary>>(`/hospitals/${hospital.hospitalId}/patients?q=${encodeURIComponent(term)}&pageSize=20`)
        .then((r) => {
          setRows(r.items);
          setTotal(r.total);
          setError(null);
        })
        .catch(setError);
    }, 300);
    return () => clearTimeout(t);
  }, [q, hospital.hospitalId]);

  return (
    <div>
      <input className="field-input" placeholder={placeholder ?? 'Patient ID (LUM-P-…), phone, email or name'} value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} aria-label="Search patients" />
      <ErrorBox error={error} />
      {rows !== null ? (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-md border border-line">
          {rows.length > 1 && isPhone(q) ? <p className="border-b border-line bg-warning/10 px-3 py-2 text-sm text-navy">{rows.length} people use this number. Ask who the patient is, then choose them.</p> : null}
          {rows.length === 0 ? <p className="px-3 py-4 text-sm text-muted">No patient found. Check the spelling or register a new patient.</p> : (
            <ul className="divide-y divide-line">
              {rows.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => onPick(p)} disabled={p.status === 'MERGED'} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-canvas disabled:opacity-50">
                    <span>
                      <span className="font-medium text-navy">{p.fullName}</span>
                      <span className="ml-2 font-mono text-xs text-muted">{p.globalPatientId}</span>
                      <span className="block text-xs text-muted">{age(p.dateOfBirth)} y{p.gender ? ` · ${titleCase(p.gender)}` : ''} · DOB {p.dateOfBirth}{p.phone ? ` · ${p.phone}` : ''}{p.city ? ` · ${p.city}` : ''}</span>
                    </span>
                    <span className="flex shrink-0 gap-1">
                      {p.familyRelationship ? <span className="badge bg-primary/10 text-primary">{FAMILY[p.familyRelationship] ?? 'Family member'}</span> : null}
                      {p.status !== 'ACTIVE' ? <span className="badge bg-canvas text-muted">{p.status === 'MERGED' ? 'Merged' : titleCase(p.status)}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {total > rows.length ? <p className="border-t border-line px-3 py-1.5 text-xs text-muted">Showing {rows.length} of {total}. Add more detail to narrow the search.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
