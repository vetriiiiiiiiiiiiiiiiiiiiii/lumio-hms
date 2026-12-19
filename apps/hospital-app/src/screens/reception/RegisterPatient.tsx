import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import type { DuplicateCandidate, PatientSummary } from '../../lib/types';
import { age, ErrorBox, Field, fieldErrors, Modal, Select, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

const REASON_LABEL: Record<string, string> = {
  SAME_PHONE: 'same phone',
  SAME_EMAIL: 'same email',
  SAME_NAME_AND_DOB: 'same name and date of birth',
  SIMILAR_NAME_AND_DOB: 'similar name, same date of birth',
};

export function RegisterPatient({ hospital, onClose, onRegistered, source = 'RECEPTION' }: { hospital: Hospital; onClose: () => void; onRegistered: (p: PatientSummary) => void; source?: 'RECEPTION' | 'PHONE' }) {
  const [f, setF] = useState({ fullName: '', dateOfBirth: '', gender: '', phone: '', email: '', addressLine1: '', city: '', emergencyContactName: '', emergencyContactPhone: '', emergencyContactRelationship: '', consentConfirmed: false });
  const [candidates, setCandidates] = useState<DuplicateCandidate[] | null>(null);
  const { busy, error, run } = useAction();
  const errs = fieldErrors(error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value });

  async function submit(acknowledge: boolean) {
    const body = Object.fromEntries(Object.entries({ ...f, source, acknowledgePossibleDuplicates: acknowledge }).filter(([, v]) => v !== ''));
    await run(async () => {
      try {
        const res = await api<{ patient: PatientSummary }>(`/hospitals/${hospital.hospitalId}/patients`, { body });
        onRegistered(res.patient);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'POSSIBLE_DUPLICATE') {
          setCandidates((e.details as unknown as { candidates: DuplicateCandidate[] }).candidates);
          return;
        }
        throw e;
      }
    });
  }

  if (candidates) {
    return (
      <Modal title="This patient may already be registered" onClose={onClose}>
        <p className="mb-3 text-sm text-ink">Check these records with the patient before creating a new one. Records are never merged automatically.</p>
        <ul className="mb-4 divide-y divide-line rounded-md border border-line">
          {candidates.map((c) => (
            <li key={c.patient.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div>
                <p className="font-medium text-navy">{c.patient.fullName} <span className="font-mono text-xs text-muted">{c.patient.globalPatientId}</span></p>
                <p className="text-xs text-muted">DOB {c.patient.dateOfBirth} ({age(c.patient.dateOfBirth)} y){c.patient.phone ? ` · ${c.patient.phone}` : ''} · Matches: {c.reasons.map((r) => REASON_LABEL[r] ?? r).join(', ')}</p>
              </div>
              <button className="btn-secondary h-8 shrink-0" onClick={() => onRegistered(c.patient)}>Use this record</button>
            </li>
          ))}
        </ul>
        <ErrorBox error={error} />
        <div className="flex justify-between gap-2">
          <button className="btn-ghost" onClick={() => setCandidates(null)}>Back to form</button>
          <button className="btn-secondary" disabled={busy} onClick={() => submit(true)}>{busy ? 'Saving…' : 'Different person — create new record'}</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={source === 'PHONE' ? 'Register patient (phone call)' : 'Register patient'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(false); }} className="space-y-4">
        <ErrorBox error={error} />
        <Field label="Full name" name="fullName" value={f.fullName} onChange={set('fullName')} error={errs.fullName} required autoFocus />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Date of birth" name="dateOfBirth" type="date" value={f.dateOfBirth} onChange={set('dateOfBirth')} error={errs.dateOfBirth} required max={new Date().toISOString().slice(0, 10)} />
          <Select label="Gender (optional)" name="gender" value={f.gender} onChange={set('gender')}>
            <option value="">Not recorded</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option><option value="UNDISCLOSED">Prefers not to say</option>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Mobile number" name="phone" type="tel" value={f.phone} onChange={set('phone')} error={errs.phone} required placeholder="+91 98765 43210" />
          <Field label="Email (optional)" name="email" type="email" value={f.email} onChange={set('email')} error={errs.email} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Address (optional)" name="addressLine1" value={f.addressLine1} onChange={set('addressLine1')} />
          <Field label="City (optional)" name="city" value={f.city} onChange={set('city')} />
        </div>
        <fieldset className="rounded-md border border-line p-3">
          <legend className="px-1 text-xs font-medium text-muted">Emergency contact (optional)</legend>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Name" name="emergencyContactName" value={f.emergencyContactName} onChange={set('emergencyContactName')} />
            <Field label="Phone" name="emergencyContactPhone" type="tel" value={f.emergencyContactPhone} onChange={set('emergencyContactPhone')} error={errs.emergencyContactPhone} />
            <Field label="Relationship" name="emergencyContactRelationship" value={f.emergencyContactRelationship} onChange={set('emergencyContactRelationship')} />
          </div>
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={f.consentConfirmed} onChange={set('consentConfirmed')} className="mt-0.5" required />
          <span>The patient agreed to the registration terms and privacy notice{source === 'PHONE' ? ' on the call' : ''}.</span>
        </label>
        {errs.consentConfirmed ? <p className="text-xs text-critical">{errs.consentConfirmed}</p> : null}
        <div className="flex justify-end gap-2 pt-1"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Register'}</button></div>
      </form>
    </Modal>
  );
}
