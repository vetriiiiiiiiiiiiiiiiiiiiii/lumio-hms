import { useState } from 'react';
import { askPregnancy, EMPTY_HEALTH, healthBody, healthProblem, HealthQuestions, Steps } from '@lumio/ui/health-questions';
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
  const [f, setF] = useState({ fullName: '', dateOfBirth: '', gender: '', phone: '', email: '', preferredLanguage: '', addressLine1: '', city: '', state: '', postalCode: '', emergencyContactName: '', emergencyContactPhone: '', emergencyContactRelationship: '', consentConfirmed: false });
  const [health, setHealth] = useState(EMPTY_HEALTH);
  const [step, setStep] = useState(0);
  const [candidates, setCandidates] = useState<DuplicateCandidate[] | null>(null);
  /** The person (name, date of birth, number) staff already confirmed is not a duplicate. */
  const [different, setDifferent] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const errs = fieldErrors(error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value });
  const person = `${f.fullName}|${f.dateOfBirth}|${f.phone}|${f.email}`;
  const go = (n: number) => { setProblem(null); setStep(n); };

  /** Looks for the same person first, before anyone types the rest. */
  async function checkPerson() {
    await run(async () => {
      if (different !== person) {
        const r = await api<{ candidates: DuplicateCandidate[] }>(`/hospitals/${hospital.hospitalId}/patients/duplicate-check`, { body: { fullName: f.fullName, dateOfBirth: f.dateOfBirth, phone: f.phone, ...(f.email ? { email: f.email } : {}) } });
        if (r.candidates.length) return setCandidates(r.candidates);
      }
      go(1);
    });
  }

  async function submit(acknowledge: boolean) {
    const answers = healthBody(health);
    const body = { ...Object.fromEntries(Object.entries({ ...f, source, acknowledgePossibleDuplicates: acknowledge }).filter(([, v]) => v !== '')), ...(answers ? { health: answers } : {}) };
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

  function next() {
    if (step === 0) return void checkPerson();
    if (step === 1 && Boolean(f.emergencyContactName.trim()) !== Boolean(f.emergencyContactPhone.trim())) return setProblem('Enter both the name and the phone number of the emergency contact, or leave both empty.');
    if (step === 2 && healthProblem(health)) return setProblem(healthProblem(health));
    if (step < 3) return go(step + 1);
    void submit(different === person);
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
          <button className="btn-secondary" disabled={busy} onClick={() => { setDifferent(person); setCandidates(null); if (step === 0) go(1); else void submit(true); }}>{busy ? 'Saving…' : step === 0 ? 'Different person: continue' : 'Different person: create new record'}</button>
        </div>
      </Modal>
    );
  }

  const answers = healthBody(health);
  return (
    <Modal title={source === 'PHONE' ? 'New patient (phone call)' : 'New patient'} onClose={onClose}>
      <Steps labels={['Patient', 'Contact', 'Health', 'Confirm']} current={step} />
      <form onSubmit={(e) => { e.preventDefault(); next(); }} className="space-y-4">
        <ErrorBox error={error} />
        {problem ? <p role="alert" className="rounded-md border border-critical/30 bg-critical/5 px-3 py-2 text-sm text-critical">{problem}</p> : null}

        {step === 0 ? (
          <>
            <Field label="Full name" name="fullName" value={f.fullName} onChange={set('fullName')} error={errs.fullName} required autoFocus />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mobile number" name="phone" type="tel" value={f.phone} onChange={set('phone')} error={errs.phone} required placeholder="98765 43210" />
              <Field label="Date of birth" name="dateOfBirth" type="date" value={f.dateOfBirth} onChange={set('dateOfBirth')} error={errs.dateOfBirth} required max={new Date().toISOString().slice(0, 10)} hint={f.dateOfBirth && age(f.dateOfBirth) >= 0 ? `${age(f.dateOfBirth)} years old` : undefined} />
              <Select label="Gender" name="gender" value={f.gender} onChange={set('gender')} required>
                <option value="">Choose…</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option><option value="UNDISCLOSED">Prefers not to say</option>
              </Select>
              <Select label="Speaks" name="preferredLanguage" value={f.preferredLanguage} onChange={set('preferredLanguage')}>
                <option value="">Not asked</option><option value="ta">Tamil</option><option value="en">English</option>
              </Select>
            </div>
          </>
        ) : step === 1 ? (
          <>
            <Field label="Email (optional)" name="email" type="email" value={f.email} onChange={set('email')} error={errs.email} hint="Reports, prescriptions and bills are sent here. Read it back to the patient." autoFocus />
            <Field label="Address (optional)" name="addressLine1" value={f.addressLine1} onChange={set('addressLine1')} />
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="City" name="city" value={f.city} onChange={set('city')} />
              <Field label="State" name="state" value={f.state} onChange={set('state')} />
              <Field label="PIN code" name="postalCode" inputMode="numeric" value={f.postalCode} onChange={set('postalCode')} maxLength={12} />
            </div>
            <fieldset className="rounded-md border border-line p-3">
              <legend className="px-1 text-sm font-medium text-ink">Who should we call in an emergency?</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Name" name="emergencyContactName" value={f.emergencyContactName} onChange={set('emergencyContactName')} />
                <Field label="Phone" name="emergencyContactPhone" type="tel" value={f.emergencyContactPhone} onChange={set('emergencyContactPhone')} error={errs.emergencyContactPhone} />
                <Select label="Relationship" name="emergencyContactRelationship" value={f.emergencyContactRelationship} onChange={set('emergencyContactRelationship')}>
                  <option value="">Choose…</option>{['Husband', 'Wife', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Friend', 'Other'].map((r) => <option key={r}>{r}</option>)}
                </Select>
              </div>
            </fieldset>
          </>
        ) : step === 2 ? (
          <>
            <p className="rounded-md bg-primary-subtle px-3 py-2 text-sm text-ink">Ask the patient and tap the answers. Skip anything they do not want to say. The doctor sees these answers.</p>
            <HealthQuestions value={health} onChange={(h) => { setHealth(h); setProblem(null); }} pregnancy={askPregnancy(f.gender, f.dateOfBirth)} />
          </>
        ) : (
          <>
            <dl className="divide-y divide-line rounded-md border border-line text-sm">
              {([
                ['Name', f.fullName],
                ['Age', `${age(f.dateOfBirth)} years (${f.dateOfBirth})`],
                ['Mobile', f.phone],
                ['Email', f.email || 'Not given'],
                ['Address', [f.addressLine1, f.city, f.state, f.postalCode].filter(Boolean).join(', ') || 'Not given'],
                ['Emergency contact', f.emergencyContactName ? `${f.emergencyContactName}, ${f.emergencyContactPhone}` : 'Not given'],
                ['Health questions', answers ? 'Answered' : 'Not answered'],
              ] as const).map(([k, v]) => <div key={k} className="flex justify-between gap-4 px-3 py-2"><dt className="text-muted">{k}</dt><dd className="text-right text-ink">{v}</dd></div>)}
            </dl>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={f.consentConfirmed} onChange={set('consentConfirmed')} className="mt-0.5 h-4 w-4 accent-primary" required />
              <span>The patient agreed to the registration terms and privacy notice{source === 'PHONE' ? ' on the call' : ''}{answers ? ', and to the hospital keeping their health answers' : ''}.</span>
            </label>
            {errs.consentConfirmed ? <p className="text-xs text-critical">{errs.consentConfirmed}</p> : null}
          </>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          {step === 0 ? <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button> : <button type="button" className="btn-ghost" onClick={() => go(step - 1)}>← Back</button>}
          <span className="flex gap-2">
            {step === 1 ? <button type="button" className="btn-ghost" onClick={() => { if (Boolean(f.emergencyContactName.trim()) !== Boolean(f.emergencyContactPhone.trim())) next(); else go(3); }}>Skip to the end</button> : null}
            <button className="btn-primary" disabled={busy}>{busy ? 'Please wait…' : step === 3 ? 'Register patient' : 'Next →'}</button>
          </span>
        </div>
      </form>
    </Modal>
  );
}
