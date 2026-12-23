'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { askPregnancy, EMPTY_HEALTH, healthBody, healthForm, healthProblem, HealthQuestions, Steps, type HealthProfile } from '@lumio/ui/health-questions';
import { SiteHeader } from '@/components/brand';
import { Field, fieldErrors, FormError } from '@/components/form';
import { api } from '@/lib/api';
import { usePatient } from '@/lib/patient';

const RELATIONSHIPS = ['Husband', 'Wife', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Friend', 'Other'];
const blank = { gender: '', addressLine1: '', city: '', state: '', postalCode: '', emergencyContactName: '', emergencyContactPhone: '', emergencyContactRelationship: '' };

/** New-patient questions for the person chosen in the profile bar. Can be updated at any time. */
export default function HealthPage() {
  const { profile, error: loadError } = usePatient();
  const [about, setAbout] = useState(blank);
  const [health, setHealth] = useState(EMPTY_HEALTH);
  const [ready, setReady] = useState(false);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!profile) return;
    const e = profile.contacts.filter((c) => c.type === 'EMERGENCY_CONTACT').at(-1);
    setAbout({
      gender: profile.gender ?? '',
      addressLine1: profile.addressLine1 ?? '',
      city: profile.city ?? '',
      state: profile.state ?? '',
      postalCode: profile.postalCode ?? '',
      emergencyContactName: e?.name ?? '',
      emergencyContactPhone: e?.value ?? '',
      emergencyContactRelationship: e?.relationship ?? '',
    });
    api<{ profile: HealthProfile | null }>('/patients/me/health-profile').then((r) => { setHealth(healthForm(r.profile)); setReady(true); }).catch(setError);
  }, [profile]);

  const errs = fieldErrors(error);
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setAbout((f) => ({ ...f, [k]: e.target.value }));
  const go = (n: number) => { setProblem(null); setStep(n); window.scrollTo(0, 0); };

  async function next(e: React.FormEvent) {
    e.preventDefault();
    if (step === 0) {
      if (Boolean(about.emergencyContactName.trim()) !== Boolean(about.emergencyContactPhone.trim())) return setProblem('Enter both the name and the phone number to call in an emergency, or leave both empty.');
      return go(1);
    }
    const p = healthProblem(health);
    if (p) return setProblem(p);
    setProblem(null);
    setBusy(true);
    setError(null);
    try {
      const mine = Object.fromEntries(Object.entries(about).filter(([, v]) => v.trim() !== ''));
      await api('/patients/me/health-profile', { method: 'PUT', body: { ...mine, ...(healthBody(health) ?? {}) } });
      setSaved(true);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err);
      if (Object.keys(fieldErrors(err)).some((k) => k in blank)) setStep(0);
    } finally {
      setBusy(false);
    }
  }

  const first = profile?.fullName.split(' ')[0];
  return (
    <>
      <SiteHeader><Link href="/patient" className="btn-ghost">Home</Link></SiteHeader>
      <main className="mx-auto w-full max-w-2xl flex-1 px-5 py-8">
        {saved ? (
          <div className="card p-6 text-center">
            <h1 className="text-xl font-semibold text-navy">Thank you, that is saved</h1>
            <p className="mt-2 text-sm text-muted">The doctor will see these answers at the visit. You can change them at any time.</p>
            <div className="mt-5 flex flex-wrap justify-center gap-3"><Link href="/patient/book" className="btn-primary">Book an appointment</Link><Link href="/patient" className="btn-secondary">Go to home</Link></div>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-semibold text-navy">Health details{first ? ` for ${first}` : ''}</h1>
            <p className="mb-5 mt-1 text-sm text-muted">Takes about 2 minutes. Skip anything you do not want to answer. Only staff involved in the care can see the health answers.</p>
            <FormError error={loadError ?? error} />
            {!ready ? (loadError || error ? null : <div className="card h-72 animate-pulse" aria-busy="true" />) : (
              <form onSubmit={next} className="card mt-3 p-5" noValidate>
                <Steps labels={['About you', 'Your health']} current={step} />
                {problem ? <p role="alert" className="mb-4 rounded-md border border-critical/30 bg-critical/5 px-3 py-2 text-sm text-critical">{problem}</p> : null}
                {step === 0 ? (
                  <div className="space-y-4">
                    <div>
                      <label htmlFor="gender" className="field-label">Gender</label>
                      <select id="gender" className="field-input" value={about.gender} onChange={set('gender')}>
                        <option value="">Choose…</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option><option value="UNDISCLOSED">Prefer not to say</option>
                      </select>
                    </div>
                    <Field label="Address" name="addressLine1" autoComplete="street-address" value={about.addressLine1} onChange={set('addressLine1')} error={errs.addressLine1} />
                    <div className="grid gap-4 sm:grid-cols-3">
                      <Field label="City" name="city" autoComplete="address-level2" value={about.city} onChange={set('city')} error={errs.city} />
                      <Field label="State" name="state" autoComplete="address-level1" value={about.state} onChange={set('state')} error={errs.state} />
                      <Field label="PIN code" name="postalCode" inputMode="numeric" autoComplete="postal-code" maxLength={12} value={about.postalCode} onChange={set('postalCode')} error={errs.postalCode} />
                    </div>
                    <h2 className="pt-2 font-semibold text-navy">Who should we call in an emergency?</h2>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <Field label="Name" name="emergencyContactName" value={about.emergencyContactName} onChange={set('emergencyContactName')} error={errs.emergencyContactName} />
                      <Field label="Mobile number" name="emergencyContactPhone" type="tel" value={about.emergencyContactPhone} onChange={set('emergencyContactPhone')} error={errs.emergencyContactPhone} />
                      <div>
                        <label htmlFor="rel" className="field-label">Relationship</label>
                        <select id="rel" className="field-input" value={about.emergencyContactRelationship} onChange={set('emergencyContactRelationship')}>
                          <option value="">Choose…</option>
                          {[...new Set([...RELATIONSHIPS, ...(about.emergencyContactRelationship ? [about.emergencyContactRelationship] : [])])].map((r) => <option key={r}>{r}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>
                ) : <HealthQuestions value={health} onChange={(h) => { setHealth(h); setProblem(null); }} pregnancy={askPregnancy(about.gender, profile?.dateOfBirth)} />}
                <div className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
                  {step === 0 ? <Link href="/patient" className="btn-ghost">Not now</Link> : <button type="button" className="btn-ghost" onClick={() => go(0)}>← Back</button>}
                  <button className="btn-primary" disabled={busy}>{step === 0 ? 'Next →' : busy ? 'Saving…' : 'Save my answers'}</button>
                </div>
              </form>
            )}
          </>
        )}
      </main>
    </>
  );
}
