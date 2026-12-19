import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { TimelineEvent } from '../../lib/clinical';
import { Empty, ErrorBox, fmtDateTime } from '../../components/ui';
import type { Hospital } from '../Workspace';

const KINDS: Array<[string, string]> = [
  ['', 'Everything'],
  ['appointment,visit', 'Visits'],
  ['consultation,diagnosis', 'Consultations'],
  ['vital', 'Vitals'],
  ['prescription', 'Prescriptions'],
  ['follow_up,referral', 'Follow-ups & referrals'],
  ['allergy', 'Allergies'],
  ['note', 'Notes'],
];
const DOT: Record<string, string> = { appointment: 'bg-navy', visit: 'bg-navy', consultation: 'bg-primary', diagnosis: 'bg-primary', vital: 'bg-success', prescription: 'bg-warning', allergy: 'bg-critical', referral: 'bg-muted', follow_up: 'bg-muted', note: 'bg-line' };

/** The patient journey from saved records only. Other hospitals appear only with the patient's consent. */
export function Timeline({ hospital, patientId, breakGlassReason }: { hospital: Hospital; patientId: string; breakGlassReason?: string }) {
  const [kinds, setKinds] = useState('');
  const [all, setAll] = useState(false);
  const [data, setData] = useState<{ events: TimelineEvent[]; crossHospital: boolean; crossHospitalRequestedButNotConsented: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const q = new URLSearchParams();
    if (kinds) q.set('kinds', kinds);
    if (all) q.set('allHospitals', 'true');
    if (breakGlassReason) q.set('breakGlassReason', breakGlassReason);
    setData(null);
    api<typeof data & object>(`/hospitals/${hospital.hospitalId}/patients/${patientId}/timeline?${q}`).then(setData).catch(setError);
  }, [hospital.hospitalId, patientId, kinds, all, breakGlassReason]);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {KINDS.map(([k, label]) => <button key={label} onClick={() => setKinds(k)} className={`rounded-full border px-3 py-1 text-xs ${kinds === k ? 'border-primary bg-primary-subtle text-primary' : 'border-line'}`}>{label}</button>)}
        <label className="ml-auto flex items-center gap-1.5 text-xs"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include other Lumio hospitals</label>
      </div>
      {data?.crossHospitalRequestedButNotConsented ? <p className="mb-2 rounded-md bg-warning/10 px-3 py-2 text-xs">The patient has not consented to sharing records between hospitals, so only this hospital is shown (allergies are always shared).</p> : null}
      <ErrorBox error={error} />
      {data === null ? <div className="h-40 animate-pulse" /> : data.events.length === 0 ? <Empty title="Nothing recorded yet" /> : (
        <ol className="relative ml-2 border-l border-line">
          {data.events.map((e) => (
            <li key={e.id} className="mb-3 ml-4">
              <span className={`absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full ${DOT[e.kind] ?? 'bg-muted'}`} />
              <p className="text-xs text-muted">{fmtDateTime(e.at)}{e.hospital.id !== hospital.hospitalId ? ` · ${e.hospital.name}` : ''}</p>
              <p className="text-sm font-medium text-navy">{e.title}</p>
              {e.detail ? <p className="text-xs text-muted">{e.detail}</p> : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
