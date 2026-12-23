import { useEffect, useState } from 'react';
import { SavedCopy } from '../../components/SavedCopy';
import { DocInfoLine } from '../../components/DocInfo';
import { PrintButtons } from '../../components/PrintButtons';
import { api, ApiError } from '../../lib/api';
import { TIMINGS, timingLabel, type Prescription, type RxItem } from '../../lib/clinical';
import { ErrorBox, fmtDateTime, Modal, useAction } from '../../components/ui';
import { Formulary, StockBadge, type FormularyItem } from './Formulary';
import type { Hospital } from '../Workspace';

const blank = (): RxItem => ({ medicineName: '', strength: '', form: 'Tablet', dose: '1 tablet', route: 'Oral', frequency: '', durationDays: 5, quantity: null, timing: 'AFTER_FOOD', instructions: '' });
const FREQUENCIES = ['Once daily', 'Twice daily', 'Three times a day', 'Four times a day', 'At night', 'When required', 'Once a week'];

/** Draft editor: the whole list is saved at once; finalize checks the patient's drug allergies. */
export function PrescriptionEditor({ hospital, consultationId, draft, onChanged, saveRef }: { hospital: Hospital; consultationId: string; draft: Prescription | null; onChanged: () => void; saveRef?: { current: null | (() => Promise<unknown>) } }) {
  const [touched, setTouched] = useState(false);
  const [stock, setStock] = useState<Record<string, FormularyItem>>({});
  const [items, setItems] = useState<RxItem[]>(draft?.items.length ? draft.items : [blank()]);
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [override, setOverride] = useState<string | null>(null);
  const { busy, error, run, setError } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  useEffect(() => {
    setItems(draft?.items.length ? draft.items : [blank()]);
    setNotes(draft?.notes ?? '');
    setTouched(false);
  }, [draft]);

  const clean = () =>
    items
      .filter((i) => i.medicineName.trim())
      .map((i) => ({
        medicineName: i.medicineName,
        strength: i.strength || undefined,
        form: i.form || undefined,
        dose: i.dose,
        route: i.route,
        frequency: i.frequency,
        durationDays: i.durationDays ? Number(i.durationDays) : undefined,
        quantity: i.quantity ? Number(i.quantity) : undefined,
        timing: i.timing,
        instructions: i.instructions || undefined,
        medicineId: i.medicineId || undefined,
      }));

  const save = async () => {
    const body = { items: clean(), notes: notes || undefined };
    return draft ? api<Prescription>(`${base}/prescriptions/${draft.id}`, { method: 'PUT', body }) : api<Prescription>(`${base}/consultations/${consultationId}/prescriptions`, { body });
  };

  // Lets "Close file" save typed lines first, so none are lost.
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = touched && clean().length > 0 ? save : null;
    return () => { saveRef.current = null; };
  });

  /** One click on a stock line fills a prescription row; the doctor only adds how often and for how long. */
  const pick = (m: FormularyItem) => {
    setTouched(true);
    setStock((s) => ({ ...s, [m.id]: m }));
    const solid = /tablet|capsule/i.test(m.form);
    const row: RxItem = { ...blank(), medicineId: m.id, medicineName: m.brandName ? `${m.genericName} (${m.brandName})` : m.genericName, strength: m.strength ?? '', form: m.form, dose: solid ? `1 ${m.form.toLowerCase()}` : '', route: solid || /syrup|suspension/i.test(m.form) ? 'Oral' : '' };
    const free = items.findIndex((i) => !i.medicineName.trim());
    setItems(free >= 0 ? items.map((i, n) => (n === free ? row : i)) : [...items, row]);
  };

  async function finalize(reason?: string) {
    await run(async () => {
      const p = await save();
      try {
        await api(`${base}/prescriptions/${p.id}/finalize`, { body: reason ? { overrideAllergyReason: reason } : {} });
        setOverride(null);
        onChanged();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'ALLERGY_CONFLICT') {
          setOverride('');
          onChanged();
        }
        throw e;
      }
    });
  }

  // Typing over the name, strength or form means it is no longer the medicine picked from stock.
  const set = (n: number, k: keyof RxItem, v: string) => { setTouched(true); setItems(items.map((it, i) => (i === n ? { ...it, ...(k === 'medicineName' || k === 'strength' ? { medicineId: null } : {}), [k]: k === 'durationDays' || k === 'quantity' ? (v === '' ? null : Number(v)) : v } : it))); };

  return (
    <div className="space-y-3">
      <ErrorBox error={error} />
      <Formulary base={base} onPick={pick} onStock={(rows) => setStock((s) => ({ ...s, ...Object.fromEntries(rows.map((m) => [m.id, m])) }))} />
      <div className="space-y-2">
        {items.map((it, n) => (
          <div key={n} className="rounded-md border border-line p-3">
            <div className="grid grid-cols-6 gap-2 md:grid-cols-12">
              <RxField label="Medicine" className="col-span-6"><input className="field-input h-9" aria-label="Medicine" value={it.medicineName} onChange={(e) => set(n, 'medicineName', e.target.value)} placeholder="Pick from stock above, or type a name" /></RxField>
              <RxField label="Strength" className="col-span-2"><input className="field-input h-9" aria-label="Strength" value={it.strength ?? ''} onChange={(e) => set(n, 'strength', e.target.value)} placeholder="500 mg" /></RxField>
              <RxField label="Dose" className="col-span-2"><input className="field-input h-9" aria-label="Dose" value={it.dose} onChange={(e) => set(n, 'dose', e.target.value)} /></RxField>
              <RxField label="Route" className="col-span-2"><input className="field-input h-9" aria-label="Route" value={it.route} onChange={(e) => set(n, 'route', e.target.value)} /></RxField>
              <RxField label="How often" className="col-span-3"><input className="field-input h-9" aria-label="Frequency" list="rx-frequencies" value={it.frequency} onChange={(e) => set(n, 'frequency', e.target.value)} placeholder="Three times a day" /></RxField>
              <RxField label="When" className="col-span-3"><select className="field-input h-9" aria-label="Timing" value={it.timing} onChange={(e) => set(n, 'timing', e.target.value)}>{TIMINGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></RxField>
              <RxField label="Days" className="col-span-1"><input className="field-input h-9 px-2" aria-label="Days" type="number" min={1} value={it.durationDays ?? ''} onChange={(e) => set(n, 'durationDays', e.target.value)} /></RxField>
              <RxField label="Qty" className="col-span-2"><input className="field-input h-9" aria-label="Quantity" type="number" min={0} step="0.5" value={it.quantity ?? ''} onChange={(e) => set(n, 'quantity', e.target.value)} placeholder="Auto" title="Leave empty and the pharmacy works it out from dose, frequency and days" /></RxField>
              <RxField label="Instructions" className="col-span-3"><input className="field-input h-9" aria-label="Instructions" value={it.instructions ?? ''} onChange={(e) => set(n, 'instructions', e.target.value)} placeholder="Optional" /></RxField>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs">
              {it.medicineId && stock[it.medicineId] ? <StockBadge m={stock[it.medicineId]!} need={Number(it.quantity ?? 0)} /> : <span className="text-muted">{it.medicineName.trim() && !it.medicineId ? 'Typed by hand: stock not checked' : ''}</span>}
              <button type="button" className="text-muted hover:text-critical" aria-label="Remove medicine" onClick={() => { setTouched(true); setItems(items.length > 1 ? items.filter((_, i) => i !== n) : [blank()]); }}>Remove</button>
            </div>
          </div>
        ))}
        <datalist id="rx-frequencies">{FREQUENCIES.map((f) => <option key={f} value={f} />)}</datalist>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setItems([...items, blank()])}>Add medicine</button>
        <input className="field-input h-8 max-w-md flex-1" aria-label="Prescription notes" placeholder="Notes for the pharmacist or patient (optional)" value={notes} onChange={(e) => { setTouched(true); setNotes(e.target.value); }} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {draft ? <button type="button" className="btn-ghost" disabled={busy} onClick={() => run(async () => { await api(`${base}/prescriptions/${draft.id}`, { method: 'DELETE' }); onChanged(); })}>Discard draft</button> : null}
        <button type="button" className="btn-secondary" disabled={busy || clean().length === 0} onClick={() => run(async () => { await save(); onChanged(); })}>Save draft</button>
        <button type="button" className="btn-primary" disabled={busy || clean().length === 0} onClick={() => { setError(null); void finalize(); }}>{busy ? 'Working…' : 'Finalize prescription'}</button>
      </div>
      {override !== null ? (
        <Modal title="Possible allergy" onClose={() => setOverride(null)}>
          <ErrorBox error={error} />
          <p className="my-3 text-sm">Change the medicine, or record why it is safe to give. The override is kept in the audit log.</p>
          <textarea className="field-input h-20" aria-label="Override reason" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="e.g. Tolerated this drug before under supervision" />
          <div className="mt-3 flex justify-end gap-2"><button className="btn-secondary" onClick={() => setOverride(null)}>Change medicine</button><button className="btn-primary bg-critical hover:bg-critical/90" disabled={busy || override.trim().length < 10} onClick={() => finalize(override.trim())}>Override and finalize</button></div>
        </Modal>
      ) : null}
    </div>
  );
}

function RxField({ label, className, children }: { label: string; className: string; children: React.ReactNode }) {
  return <label className={`block min-w-0 ${className}`}><span className="mb-0.5 block text-xs text-muted">{label}</span>{children}</label>;
}

export function PrescriptionCard({ hospital, p, canAct, onChanged }: { hospital: Hospital; p: Prescription; canAct: boolean; onChanged: () => void }) {
  const [printing, setPrinting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { busy, error, run } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  return (
    <div className={`rounded-md border border-line p-3 ${p.status !== 'FINALIZED' ? 'opacity-70' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm"><span className="font-mono font-semibold text-primary">{p.prescriptionNumber}</span> <span className="text-muted">v{p.version} · {p.status.toLowerCase()} {p.finalizedAt ? `· ${fmtDateTime(p.finalizedAt)}` : ''}</span></p>
        <span className="flex gap-1">
          <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setPrinting(true)}>Print</button>
          {canAct && p.status === 'FINALIZED' ? <button className="btn-ghost h-7 px-2 text-xs" disabled={busy} onClick={() => run(async () => { await api(`${base}/prescriptions/${p.id}/revise`, { body: {} }); onChanged(); })}>Revise</button> : null}
          {canAct && p.status === 'FINALIZED' ? <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setCancelling(true)}>Cancel</button> : null}
        </span>
      </div>
      <ErrorBox error={error} />
      <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-sm">
        {p.items.map((i) => <li key={i.id}><span className="font-medium">{i.medicineName}</span> {i.strength} — {i.dose}, {i.route}, {i.frequency}{i.durationDays ? `, ${i.durationDays} days` : ''}{i.timing !== 'ANY' ? `, ${timingLabel(i.timing).toLowerCase()}` : ''}{i.instructions ? ` (${i.instructions})` : ''}</li>)}
      </ol>
      {p.cancelReason ? <p className="mt-1 text-xs text-critical">Cancelled: {p.cancelReason}</p> : null}
      {printing ? <PrintPrescription hospital={hospital} id={p.id} onClose={() => setPrinting(false)} /> : null}
      {cancelling ? <CancelPrescription hospital={hospital} p={p} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); onChanged(); }} /> : null}
    </div>
  );
}

function CancelPrescription({ hospital, p, onClose, onDone }: { hospital: Hospital; p: Prescription; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Cancel ${p.prescriptionNumber}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api(`/hospitals/${hospital.hospitalId}/prescriptions/${p.id}/cancel`, { body: { reason } }))) !== undefined) onDone(); }}>
        <ErrorBox error={error} />
        <p className="text-sm text-muted">The pharmacy will be told not to dispense it. This cannot be undone; write a new prescription if needed.</p>
        <input className="field-input" aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" required minLength={5} autoFocus />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Keep</button><button className="btn-primary" disabled={busy}>Cancel prescription</button></div>
      </form>
    </Modal>
  );
}

interface PrintView extends Prescription {
  hospital: { name: string; addressLine1: string | null; city: string | null; state: string | null; phone: string | null; email: string | null };
  patient: { globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  visit: { visitNumber: string; department: string };
  diagnoses: Array<{ description: string; icdCode: string | null; isPrimary: boolean }>;
  followUpInstructions: string | null;
  allergies: Array<{ allergen: string; severity: string }>;
  isFinal: boolean;
}

/** A printable prescription (A4/A5). Drafts and superseded copies print with a clear "not valid" mark. */
export function PrintPrescription({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [p, setP] = useState<PrintView | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<PrintView>(`/hospitals/${hospital.hospitalId}/prescriptions/${id}/print`).then(setP).catch(setError); }, [hospital.hospitalId, id]);
  return (
    <Modal title="Prescription" onClose={onClose}>
      <ErrorBox error={error} />
      {!p ? <div className="h-64 animate-pulse" /> : (
        <>
          <div className="print-area relative bg-white text-[13px] text-ink">
            {!p.isFinal ? <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-5xl font-bold uppercase text-critical/20">{p.status === 'DRAFT' ? 'Draft — not valid' : `${p.status.toLowerCase()} — not valid`}</div> : null}
            <header className="flex items-start justify-between border-b-2 border-primary pb-2">
              <div><p className="text-lg font-bold text-navy">{p.hospital.name}</p><p className="text-xs text-muted">{[p.hospital.addressLine1, p.hospital.city, p.hospital.state].filter(Boolean).join(', ')}{p.hospital.phone ? ` · ${p.hospital.phone}` : ''}</p></div>
              <div className="text-right text-xs"><p className="font-mono font-semibold">{p.prescriptionNumber}</p><p>{p.finalizedAt ? fmtDateTime(p.finalizedAt) : 'Not finalized'}</p><p>Visit {p.visit.visitNumber}</p></div>
            </header>
            <section className="grid grid-cols-2 gap-2 border-b border-line py-2 text-xs">
              <p><b>{p.patient.fullName}</b> · {p.patient.globalPatientId}</p>
              <p className="text-right">DOB {p.patient.dateOfBirth}{p.patient.gender ? ` · ${p.patient.gender.toLowerCase()}` : ''}</p>
              <p>Allergies: <b>{p.allergies.length ? p.allergies.map((a) => a.allergen).join(', ') : 'none recorded'}</b></p>
              <p className="text-right">{p.visit.department}</p>
              {p.diagnoses.length ? <p className="col-span-2">Diagnosis: {p.diagnoses.map((d) => `${d.description}${d.icdCode ? ` (${d.icdCode})` : ''}`).join('; ')}</p> : null}
            </section>
            <p className="mt-3 text-xl font-bold text-navy">℞</p>
            <table className="mt-1 w-full text-left">
              <thead><tr className="border-b border-line text-xs text-muted"><th className="py-1">#</th><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Duration</th><th>Qty</th></tr></thead>
              <tbody>{p.items.map((i, n) => (
                <tr key={i.id} className="border-b border-line/60 align-top">
                  <td className="py-1.5">{n + 1}</td>
                  <td><b>{i.medicineName}</b> {i.strength} {i.form ? <span className="text-muted">({i.form})</span> : null}{i.instructions ? <div className="text-xs text-muted">{i.instructions}</div> : null}</td>
                  <td>{i.dose}<div className="text-xs text-muted">{i.route}</div></td>
                  <td>{i.frequency}<div className="text-xs text-muted">{timingLabel(i.timing)}</div></td>
                  <td>{i.durationDays ? `${i.durationDays} days` : '—'}</td>
                  <td>{i.quantity ?? '—'}</td>
                </tr>
              ))}</tbody>
            </table>
            {p.notes ? <p className="mt-2 text-xs">Notes: {p.notes}</p> : null}
            {p.followUpInstructions ? <p className="mt-1 text-xs">Follow-up: {p.followUpInstructions}</p> : null}
            <footer className="mt-8 flex items-end justify-between text-xs">
              <p className="text-muted">Generated by Lumio HMS. Valid only when finalized.</p>
              <div className="text-right"><p className="font-semibold">{p.prescriber.fullName}</p><p>{[p.prescriber.qualifications, p.prescriber.specialization].filter(Boolean).join(', ')}</p>{p.prescriber.registrationNumber ? <p>Reg. no. {p.prescriber.registrationNumber}{p.prescriber.registrationCouncil ? `, ${p.prescriber.registrationCouncil}` : ''}</p> : null}</div>
            </footer>
            <DocInfoLine hospitalId={hospital.hospitalId} />
          </div>
          <div className="no-print mt-4 flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Close</button><SavedCopy hospitalId={hospital.hospitalId} sourceId={id} kind="PRESCRIPTION" /><PrintButtons name="Prescription" /></div>
        </>
      )}
    </Modal>
  );
}
