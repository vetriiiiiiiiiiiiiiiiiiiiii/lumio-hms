/**
 * Imaging archive (PACS) connection over DICOMweb QIDO-RS (study search).
 *
 * Lumio HMS does not store or view images itself. When DICOMWEB_URL is set, a radiology order can
 * list the studies the archive holds for its accession number (the order number), with a viewer
 * link if DICOMWEB_VIEWER_URL is set. Unset, it reports "not connected" and never pretends.
 */
export interface StudySummary {
  studyInstanceUid: string;
  studyDate: string | null;
  description: string | null;
  modalities: string[];
  instances: number | null;
  viewerUrl: string | null;
}

type DicomJson = Record<string, { vr: string; Value?: unknown[] }>;

const first = (d: DicomJson, tag: string) => (d[tag]?.Value?.[0] as string | number | undefined) ?? null;

export function parseStudies(body: unknown, viewerTemplate?: string): StudySummary[] {
  if (!Array.isArray(body)) throw new Error('PACS answer is not a DICOM JSON array');
  return (body as DicomJson[]).flatMap((d) => {
    const uid = first(d, '0020000D');
    if (typeof uid !== 'string' || !/^[0-9.]{1,64}$/.test(uid)) return [];
    const date = first(d, '00080020');
    const n = first(d, '00201208');
    return [{
      studyInstanceUid: uid,
      studyDate: typeof date === 'string' && /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : null,
      description: (first(d, '00081030') as string | null) ?? null,
      modalities: ((d['00080061']?.Value ?? []) as unknown[]).filter((x): x is string => typeof x === 'string'),
      instances: typeof n === 'number' ? n : n !== null && Number.isFinite(Number(n)) ? Number(n) : null,
      viewerUrl: viewerTemplate ? viewerTemplate.replace('{studyUid}', encodeURIComponent(uid)) : null,
    }];
  });
}

export class DicomWebClient {
  constructor(private readonly opts: { url?: string; token?: string; viewerUrl?: string; timeoutMs?: number }) {}

  get configured(): boolean {
    return Boolean(this.opts.url);
  }

  async findStudies(q: { accessionNumber: string; patientId?: string }): Promise<StudySummary[]> {
    if (!this.opts.url) throw new Error('not connected');
    const u = new URL(`${this.opts.url}/studies`);
    u.searchParams.set('AccessionNumber', q.accessionNumber);
    if (q.patientId) u.searchParams.set('PatientID', q.patientId);
    u.searchParams.set('includefield', '00081030,00080061,00201208');
    const res = await fetch(u, {
      headers: { Accept: 'application/dicom+json', ...(this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {}) },
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8000),
    });
    if (res.status === 204) return [];
    if (!res.ok) throw new Error(`PACS answered ${res.status}`);
    return parseStudies(await res.json(), this.opts.viewerUrl);
  }
}
