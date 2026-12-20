import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface DocInfo { registrationNumber: string | null; documentFooter: string | null; email: string | null; phone: string | null }
const cache = new Map<string, Promise<DocInfo>>();

/** Loads (once per hospital) what printed documents carry from Hospital settings. */
export function loadDocInfo(hospitalId: string): Promise<DocInfo> {
  let p = cache.get(hospitalId);
  if (!p) {
    p = api<{ phone: string | null; email: string | null; documents: { registrationNumber: string | null; documentFooter: string | null } }>(`/hospitals/${hospitalId}/settings`)
      .then((s) => ({ ...s.documents, phone: s.phone, email: s.email }))
      .catch(() => ({ registrationNumber: null, documentFooter: null, email: null, phone: null }));
    cache.set(hospitalId, p);
  }
  return p;
}

/** Registration number, contact and footer text on a printed document. Renders nothing when not set. */
export function DocInfoLine({ hospitalId }: { hospitalId: string }) {
  const [d, setD] = useState<DocInfo | null>(null);
  useEffect(() => { void loadDocInfo(hospitalId).then(setD); }, [hospitalId]);
  if (!d || (!d.registrationNumber && !d.documentFooter && !d.email)) return null;
  return (
    <div className="mt-4 border-t border-line pt-2 text-[11px] text-muted">
      {[d.registrationNumber ? `Registration no. ${d.registrationNumber}` : null, d.email].filter(Boolean).join(' · ')}
      {d.documentFooter ? <p>{d.documentFooter}</p> : null}
    </div>
  );
}
