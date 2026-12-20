import { useEffect, useState } from 'react';
import { api, download } from '../lib/api';

interface SavedDoc { id: string; kind: string; title: string; number: string; version: number; status: 'CURRENT' | 'SUPERSEDED' | 'CANCELLED'; fileName: string; generatedAt: string }

/**
 * Downloads the server's saved PDF copy of a record (made when it was finalized; every download is
 * logged). Shows nothing while there is no copy yet or the user may not open this kind.
 */
export function SavedCopy({ hospitalId, sourceId, kind, className = 'btn-secondary' }: { hospitalId: string; sourceId: string; kind?: string; className?: string }) {
  const [doc, setDoc] = useState<SavedDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api<SavedDoc[]>(`/hospitals/${hospitalId}/documents?sourceId=${sourceId}`)
      .then((rows) => { if (live) setDoc(rows.find((d) => (!kind || d.kind === kind) && d.status !== 'SUPERSEDED') ?? null); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [hospitalId, sourceId, kind]);
  if (!doc) return null;
  const label = doc.status === 'CANCELLED' ? 'Saved copy (cancelled)' : `Saved copy${doc.version > 1 ? ` v${doc.version}` : ''}`;
  return (
    <button
      className={className}
      disabled={busy}
      title={`PDF saved by the server on ${new Date(doc.generatedAt).toLocaleString('en-IN')}`}
      onClick={() => {
        setBusy(true);
        setFailed(false);
        download(`/hospitals/${hospitalId}/documents/${doc.id}/download`, doc.fileName).catch(() => setFailed(true)).finally(() => setBusy(false));
      }}
    >
      {busy ? 'Downloading…' : failed ? 'Download failed — retry' : label}
    </button>
  );
}
