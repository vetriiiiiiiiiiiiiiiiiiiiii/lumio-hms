import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveRefresh } from '../../lib/live';
import { api, ApiError } from '../../lib/api';
import type { Diagnosis, Prescription, Vital, Workspace as WS } from '../../lib/clinical';
import { age, Empty, ErrorBox, Field, fmtDateTime, fmtTime, Modal, PageHeader, Select, StageBadge, StatusBadge, Tabs, titleCase, useAction, type Journey } from '../../components/ui';
import { askPregnancy, healthBody, healthForm, healthLines, healthProblem, HealthQuestions } from '@lumio/ui/health-questions';
import type { Hospital } from '../Workspace';
import { Investigations } from './Investigations';
import { PrescriptionCard, PrescriptionEditor } from './Prescription';
import { Timeline } from './Timeline';
import { RecordVitals, VitalsTable } from './Vitals';

interface Worklist {
  date: string;
  visits: Array<{
    visitId: string;
    visitNumber: string;
    tokenNumber: number;
    visitStatus: string;
    checkedInAt: string;
    department: string;
    patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
    appointment: { id: string; status: string; startAt: string; source: string; reason: string | null } | null;
    consultation: { id: string; status: string } | null;
    journey: Journey | null;
    vitalsRecorded: boolean;
  }>;
  openReferrals: Array<{ id: string; urgency: string; reason: string; createdAt: string; patient: { id: string; globalPatientId: string; fullName: string }; from: string }>;
  draftConsultations: number;
}

/** Doctor's day: today's checked-in patients, open referrals, and the consultation workspace. */
export function Consultations({ hospital }: { hospital: Hospital }) {
  const [visitId, setVisitId] = useState<string | null>(null);
  const [data, setData] = useState<Worklist | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => api<Worklist>(`/hospitals/${hospital.hospitalId}/doctor/worklist`).then((d) => { setData(d); setError(null); }).catch(setError), [hospital.hospitalId]);
  useLiveRefresh(['appointments', 'clinical', 'lab', 'radiology'], load);
  useEffect(() => { if (!visitId) { void load(); const t = setInterval(load, 20_000); return () => clearInterval(t); } }, [load, visitId]);

  if (visitId) return <ConsultationWorkspace hospital={hospital} visitId={visitId} onBack={() => setVisitId(null)} />;
  const open = data?.visits.filter((v) => v.visitStatus === 'OPEN') ?? [];
  const back = open.filter((v) => v.journey?.stage === 'RESULTS_READY');
  const atTests = open.filter((v) => v.journey?.stage === 'AT_TESTS');
  const waiting = open.filter((v) => !back.includes(v) && !atTests.includes(v));
  const done = data?.visits.filter((v) => v.visitStatus !== 'OPEN') ?? [];
  return (
    <div className="max-w-5xl">
      <PageHeader title="My patients today" subtitle={`Checked-in patients in token order${data?.draftConsultations ? ` · ${data.draftConsultations} unfinished consultation(s)` : ''}. Refreshes every 20 seconds.`} />
      <ErrorBox error={error} />
      {data === null ? <div className="card h-40 animate-pulse" /> : (
        <div className="space-y-4">
          {back.length ? <VisitTable title={`Results ready: see again (${back.length})`} rows={back} onOpen={setVisitId} /> : null}
          <VisitTable title={`Waiting and in progress (${waiting.length})`} rows={waiting} onOpen={setVisitId} empty={<Empty title="No patients waiting" body="Patients appear here when reception checks them in to your queue." />} />
          {atTests.length ? <VisitTable title={`At lab or scan (${atTests.length})`} rows={atTests} onOpen={setVisitId} /> : null}
          {data.openReferrals.length ? (
            <div className="card overflow-hidden">
              <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">Referrals to you ({data.openReferrals.length})</h2></div>
              <ReferralList hospital={hospital} rows={data.openReferrals} onChanged={load} />
            </div>
          ) : null}
          {done.length ? (
            <div className="card overflow-hidden">
              <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">Seen today ({done.length})</h2></div>
              <ul className="divide-y divide-line">{done.map((v) => (
                <li key={v.visitId} className="flex items-center justify-between px-5 py-2 text-sm"><span><b className="text-primary">{v.tokenNumber}</b> · {v.patient.fullName} <span className="text-muted">{v.patient.globalPatientId}</span>{v.journey ? <span className="ml-2"><StageBadge journey={v.journey} /></span> : null}</span><button className="btn-ghost h-7 px-2 text-xs" onClick={() => setVisitId(v.visitId)}>Open</button></li>
              ))}</ul>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function VisitTable({ title, rows, onOpen, empty }: { title: string; rows: Worklist['visits']; onOpen: (visitId: string) => void; empty?: React.ReactNode }) {
  return (
    <div className="card overflow-hidden">
      <div className="border-b border-line px-5 py-3"><h2 className="font-semibold text-navy">{title}</h2></div>
      {rows.length === 0 ? empty : (
        <table className="data"><thead><tr><th className="w-16">Token</th><th>Patient</th><th>Arrived</th><th>Reason</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((v) => (
            <tr key={v.visitId}>
              <td className="text-xl font-bold text-primary">{v.tokenNumber}</td>
              <td><span className="font-medium text-navy">{v.patient.fullName}</span><span className="block text-xs text-muted">{v.patient.globalPatientId} · {age(v.patient.dateOfBirth)} y{v.patient.gender ? ` · ${titleCase(v.patient.gender)}` : ''}</span></td>
              <td>{fmtTime(v.checkedInAt)}<span className="block text-xs text-muted">{v.appointment?.source === 'WALK_IN' ? 'Walk-in' : v.appointment ? `Booked ${fmtTime(v.appointment.startAt)}` : ''}</span></td>
              <td className="max-w-48 text-sm">{v.appointment?.reason ?? '—'}</td>
              <td>{v.journey ? <><StageBadge journey={v.journey} />{v.journey.stage === 'WAITING' ? <span className={`mt-0.5 block text-xs ${v.vitalsRecorded ? 'text-success' : 'text-muted'}`}>{v.vitalsRecorded ? 'Vitals done' : 'Vitals not taken yet'}</span> : null}</> : <StatusBadge status={v.appointment?.status ?? 'CHECKED_IN'} />}</td>
              <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => onOpen(v.visitId)}>{v.journey?.stage === 'RESULTS_READY' ? 'See results' : v.consultation ? 'Continue' : 'Start'}</button></td>
            </tr>
          ))}</tbody></table>
      )}
    </div>
  );
}

function ReferralList({ hospital, rows, onChanged }: { hospital: Hospital; rows: Worklist['openReferrals']; onChanged: () => void }) {
  const { busy, error, run } = useAction();
  const respond = (id: string, status: 'ACCEPTED' | 'DECLINED') => run(async () => { await api(`/hospitals/${hospital.hospitalId}/referrals/${id}/respond`, { body: { status } }); onChanged(); });
  return (
    <>
      <ErrorBox error={error} />
      <ul className="divide-y divide-line">{rows.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
          <span>{r.urgency === 'URGENT' ? <span className="badge mr-1 bg-critical/10 text-critical">Urgent</span> : null}<b>{r.patient.fullName}</b> <span className="text-muted">{r.patient.globalPatientId}</span><span className="block text-xs text-muted">From {r.from}, {fmtDateTime(r.createdAt)}: {r.reason}</span></span>
          <span className="flex shrink-0 gap-1"><button className="btn-primary h-8 px-3 text-xs" disabled={busy} onClick={() => respond(r.id, 'ACCEPTED')}>Accept</button><button className="btn-ghost h-8 px-2 text-xs" disabled={busy} onClick={() => respond(r.id, 'DECLINED')}>Decline</button></span>
        </li>
      ))}</ul>
    </>
  );
}

const SECTIONS: Array<[keyof NonNullable<WS['consultation']>, string, number]> = [
  ['chiefComplaint', 'Chief complaint', 2],
  ['historyOfPresentIllness', 'History of present illness', 4],
  ['pastHistory', 'Relevant past history', 3],
  ['examinationFindings', 'Examination findings', 4],
  ['assessment', 'Assessment', 3],
  ['plan', 'Plan', 3],
  ['followUpInstructions', 'Instructions for the patient', 2],
];

export function ConsultationWorkspace({ hospital, visitId, onBack }: { hospital: Hospital; visitId: string; onBack: () => void }) {
  const [ws, setWs] = useState<WS | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [breakGlass, setBreakGlass] = useState<string | undefined>();
  const [needsReason, setNeedsReason] = useState(false);
  const [tab, setTab] = useState<'consult' | 'timeline'>('consult');
  const [form, setForm] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [modal, setModal] = useState<null | 'vitals' | 'finalize' | 'amend' | 'allergy' | 'history' | 'health' | 'followup' | 'referral'>(null);
  const [prefill, setPrefill] = useState('');
  const [vitalInError, setVitalInError] = useState<Vital | null>(null);
  const act = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  // Set by the prescription editor while it holds lines that are not saved yet.
  const saveRx = useRef<null | (() => Promise<unknown>)>(null);
  const [sent, setSent] = useState<{ tokens: number[]; waiting: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const q = breakGlass ? `?breakGlassReason=${encodeURIComponent(breakGlass)}` : '';
      const w = await api<WS>(`${base}/visits/${visitId}/consultation-workspace${q}`);
      setWs(w);
      setError(null);
      setNeedsReason(false);
      if (w.consultation) {
        setForm(Object.fromEntries(SECTIONS.map(([k]) => [k, (w.consultation![k] as string | null) ?? ''])));
        setDirty(false);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CARE_RELATIONSHIP_REQUIRED') setNeedsReason(true);
      else setError(e);
    }
  }, [base, visitId, breakGlass]);
  useEffect(() => { void load(); }, [load]);

  const c = ws?.consultation ?? null;
  const canWrite = Boolean(ws?.permissions.canWrite);
  const editable = canWrite && c?.status === 'DRAFT';

  const saveDraft = async () => {
    if (!c || !dirty) return;
    const changed = Object.fromEntries(SECTIONS.filter(([k]) => (form[k] ?? '') !== ((c[k] as string | null) ?? '')).map(([k]) => [k, form[k] || null]));
    if (Object.keys(changed).length === 0) return setDirty(false);
    await api(`${base}/consultations/${c.id}`, { method: 'PATCH', body: changed });
    setDirty(false);
  };
  // Autosave a draft 2 seconds after typing stops.
  useEffect(() => {
    if (!dirty || !editable) return;
    const t = setTimeout(() => { void act.run(saveDraft); }, 2000);
    return () => clearTimeout(t);
  }, [form, dirty, editable]);

  if (needsReason) return <BreakGlass onBack={onBack} onSubmit={(r) => setBreakGlass(r)} />;
  if (error) return <div className="max-w-5xl"><button className="btn-ghost mb-2" onClick={onBack}>← Back</button><ErrorBox error={error} /></div>;
  if (!ws) return <div className="card h-64 animate-pulse" />;

  const known = new Set(ws.patient.allergies.map((a) => a.allergen.trim().toLowerCase()));
  const reported = (ws.patient.healthProfile?.allergies ?? []).filter((a) => !known.has(a.trim().toLowerCase()));
  const draftRx = ws.prescriptions.find((p) => p.status === 'DRAFT') ?? null;
  const otherRx = ws.prescriptions.filter((p) => p.status !== 'DRAFT');

  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex items-center justify-between">
        <button className="btn-ghost" onClick={async () => { if (dirty && editable) await act.run(saveDraft); onBack(); }}>← My patients</button>
        <span className="text-xs text-muted">{editable ? (act.busy ? 'Saving…' : dirty ? 'Unsaved changes' : 'Draft saved') : c?.status === 'FINALIZED' ? `Finalized ${fmtDateTime(c.finalizedAt)} · version ${c.version}` : ''}</span>
      </div>
      {breakGlass ? <p className="rounded-md bg-critical/10 px-3 py-2 text-sm text-critical">Emergency access: this view is read-only and recorded in the audit log.</p> : null}

      <div className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-lg font-semibold text-navy">{ws.patient.fullName} <span className="font-mono text-sm text-primary">{ws.patient.globalPatientId}</span></p>
            <p className="text-sm text-muted">{age(ws.patient.dateOfBirth)} years{ws.patient.gender ? ` · ${titleCase(ws.patient.gender)}` : ''} · Token {ws.visit.tokenNumber} · {ws.visit.visitNumber} · {ws.visit.department.name}{ws.visit.appointment?.reason ? ` · “${ws.visit.appointment.reason}”` : ''}</p>
          </div>
          <div className="flex gap-2">
            {ws.permissions.canRecordVitals && ws.visit.status === 'OPEN' ? <button className="btn-secondary" onClick={() => setModal('vitals')}>Record vitals</button> : null}
            {canWrite && !c && ws.visit.status === 'OPEN' ? <button className="btn-primary" disabled={act.busy} onClick={() => act.run(async () => { await api(`${base}/visits/${visitId}/consultation`, { body: {} }); await load(); })}>Start consultation</button> : null}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          {ws.patient.allergies.length ? ws.patient.allergies.map((a) => (
            <span key={a.id} className="badge bg-critical/10 text-critical" title={a.reaction ?? ''}>⚠ {a.allergen} ({titleCase(a.severity)})</span>
          )) : reported.length ? null : <span className="badge bg-canvas text-muted">{ws.patient.healthProfile?.hasAllergies === 'NO' ? 'Patient says: no allergies' : 'No known allergies recorded'}</span>}
          {reported.map((a) => ws.permissions.canRecordVitals ? (
            <button key={a} className="badge bg-critical/10 text-critical underline" title="Told by the patient. Click to record it as an allergy." onClick={() => { setPrefill(a); setModal('allergy'); }}>⚠ {a} (patient says)</button>
          ) : <span key={a} className="badge bg-critical/10 text-critical">⚠ {a} (patient says)</span>)}
          {ws.patient.conditions.map((x) => <span key={x.id} className="badge bg-warning/10 text-ink">{x.description}{x.since ? ` (since ${x.since})` : ''}</span>)}
          {ws.permissions.canRecordVitals ? <><button className="text-xs text-primary underline" onClick={() => { setPrefill(''); setModal('allergy'); }}>Add allergy</button><button className="text-xs text-primary underline" onClick={() => setModal('history')}>Add history</button></> : null}
        </div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'consult', label: 'This visit' }, { id: 'timeline', label: 'Patient timeline' }]} />
      <ErrorBox error={act.error} />
      {sent?.tokens.length ? <p className="rounded-md bg-primary-subtle px-4 py-3 text-sm text-primary" role="status">File closed. The medicines are at the pharmacy: token <b className="text-lg">{sent.tokens.join(', ')}</b></p> : null}
      {sent?.waiting ? <p className="rounded-md bg-warning/10 px-4 py-3 text-sm" role="status">File closed. This hospital has no pharmacy set up, so give the patient the printed prescription.</p> : null}

      {tab === 'timeline' ? <div className="card p-5"><Timeline hospital={hospital} patientId={ws.patient.id} breakGlassReason={breakGlass} /></div> : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-4">
            <div className="card overflow-hidden">
              <div className="border-b border-line px-4 py-2.5"><h3 className="font-semibold text-navy">Vitals</h3></div>
              <VitalsTable vitals={ws.vitals} onMarkError={ws.permissions.canRecordVitals ? setVitalInError : undefined} />
            </div>

            {c ? (
              <div className="card p-4">
                <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold text-navy">Consultation</h3>{c.status === 'FINALIZED' && canWrite ? <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setModal('amend')}>Amend</button> : null}</div>
                <div className="space-y-3">
                  {SECTIONS.map(([k, label, rows]) => (
                    <div key={k}>
                      <label className="field-label" htmlFor={k}>{label}</label>
                      {editable ? (
                        <textarea id={k} rows={rows} className="field-input h-auto py-2" value={form[k] ?? ''} onChange={(e) => { setForm({ ...form, [k]: e.target.value }); setDirty(true); }} />
                      ) : <p className="whitespace-pre-wrap text-sm">{(c[k] as string | null) || <span className="text-muted">—</span>}</p>}
                    </div>
                  ))}
                </div>
              </div>
            ) : <div className="card"><Empty title="Consultation not started" body={canWrite ? 'Start the consultation to record notes, diagnoses and prescriptions.' : 'Only the treating doctor can start this consultation.'} /></div>}

            {c ? <Diagnoses hospital={hospital} consultationId={c.id} rows={ws.diagnoses} editable={editable} canResolve={canWrite} onChanged={load} /> : null}

            <Investigations hospital={hospital} visitId={visitId} canOrder={canWrite && ws.visit.status === 'OPEN' && !breakGlass && hospital.permissions.includes('investigation.order')} breakGlassReason={breakGlass} />

            {c ? (
              <div className="card p-4">
                <h3 className="mb-2 font-semibold text-navy">Prescription</h3>
                <div className="space-y-2">{otherRx.map((p) => <PrescriptionCard key={p.id} hospital={hospital} p={p} canAct={ws.permissions.canFinalizePrescription} onChanged={load} />)}</div>
                {ws.permissions.canPrescribe && (editable || draftRx) ? <div className="mt-3"><PrescriptionEditor hospital={hospital} consultationId={c.id} draft={draftRx} onChanged={load} saveRef={saveRx} /></div> : !otherRx.length ? <p className="text-sm text-muted">No prescription.</p> : null}
              </div>
            ) : null}
          </div>

          <aside className="space-y-4">
            <div className="card p-4 text-sm">
              <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold text-navy">Told by the patient</h3>{ws.permissions.canRecordVitals ? <button className="text-xs text-primary underline" onClick={() => setModal('health')}>{ws.patient.healthProfile ? 'Update' : 'Ask now'}</button> : null}</div>
              {ws.patient.healthProfile ? (
                <>
                  <dl className="space-y-1.5">{healthLines(ws.patient.healthProfile).map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="whitespace-pre-wrap text-ink">{v}</dd></div>)}</dl>
                  <p className="mt-2 text-xs text-muted">{ws.patient.healthProfile.answeredVia === 'PATIENT' ? 'Answered online by the patient or their family' : `Asked by ${ws.patient.healthProfile.updatedBy ?? 'staff'}`}, {fmtDateTime(ws.patient.healthProfile.updatedAt)}. Not checked by a doctor.</p>
                </>
              ) : <p className="text-muted">The health questions were not answered at registration.</p>}
            </div>
            {c && editable ? (
              <div className="card p-4">
                <button className="btn-primary w-full" disabled={act.busy} onClick={async () => { if ((await act.run(async () => { await saveDraft(); await saveRx.current?.(); await load(); return true; })) === true) setModal('finalize'); }}>Close file &amp; send to pharmacy</button>
                <p className="mt-2 text-xs text-muted">Completes the visit and sends the medicines to the pharmacy. Afterwards, changes are made as amendments and every version is kept.</p>
              </div>
            ) : null}
            <div className="card p-4 text-sm">
              <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold text-navy">Follow-up</h3>{canWrite && !ws.followUp ? <button className="text-xs text-primary underline" onClick={() => setModal('followup')}>Plan</button> : null}</div>
              {ws.followUp ? <p>{ws.followUp.recommendedDate} · {titleCase(ws.followUp.status)}{ws.followUp.appointment ? ` · ${ws.followUp.appointment.appointmentNumber}` : ''}{ws.followUp.notes ? <span className="block text-xs text-muted">{ws.followUp.notes}</span> : null}</p> : <p className="text-muted">None planned.</p>}
            </div>
            <div className="card p-4 text-sm">
              <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold text-navy">Referrals</h3>{canWrite ? <button className="text-xs text-primary underline" onClick={() => setModal('referral')}>Refer</button> : null}</div>
              {ws.referrals.length ? <ul className="space-y-1">{ws.referrals.map((r) => <li key={r.id}>{r.to} <span className="text-xs text-muted">· {titleCase(r.status)}{r.urgency === 'URGENT' ? ' · urgent' : ''}</span></li>)}</ul> : <p className="text-muted">None.</p>}
            </div>
            <Notes hospital={hospital} visitId={visitId} notes={ws.notes} canWrite={ws.permissions.canRecordVitals && !breakGlass} onChanged={load} />
          </aside>
        </div>
      )}

      {modal === 'vitals' ? <RecordVitals hospital={hospital} patientId={ws.patient.id} visitId={visitId} patientName={ws.patient.fullName} onClose={() => setModal(null)} onSaved={() => { setModal(null); void load(); }} /> : null}
      {modal === 'finalize' && c ? <FinalizeDialog base={base} consultationId={c.id} draft={draftRx} onClose={() => setModal(null)} onDone={(r) => { setModal(null); setSent(r); void load(); setTimeout(() => document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' }), 50); }} /> : null}
      {modal === 'amend' && c ? <AmendDialog base={base} c={c} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'health' ? <HealthDialog base={base} patient={ws.patient} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'allergy' ? <AllergyDialog base={base} allergen={prefill} patientId={ws.patient.id} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'history' ? <HistoryDialog base={base} patientId={ws.patient.id} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'followup' ? <FollowUpDialog base={base} visitId={visitId} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {modal === 'referral' ? <ReferralDialog hospital={hospital} visitId={visitId} myStaffId={ws.visit.doctor.staffId} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} /> : null}
      {vitalInError ? <ReasonDialog title="Mark vitals entered in error" label="Reason" onClose={() => setVitalInError(null)} submit={(reason) => api(`${base}/vitals/${vitalInError.id}/entered-in-error`, { body: { reason } })} onDone={() => { setVitalInError(null); void load(); }} /> : null}
    </div>
  );
}

function BreakGlass({ onBack, onSubmit }: { onBack: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <div className="max-w-lg">
      <button className="btn-ghost mb-2" onClick={onBack}>← Back</button>
      <div className="card p-5">
        <h2 className="font-semibold text-navy">You are not this patient's doctor here</h2>
        <p className="mt-1 text-sm text-muted">Open the record only if you need it for this patient's care now. Your reason and every view are recorded and reviewed.</p>
        <textarea className="field-input mt-3 h-20" aria-label="Reason for emergency access" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Covering for Dr Meena; patient in the emergency room" />
        <div className="mt-3 flex justify-end"><button className="btn-primary bg-critical hover:bg-critical/90" disabled={reason.trim().length < 10} onClick={() => onSubmit(reason.trim())}>Open with emergency access</button></div>
      </div>
    </div>
  );
}

function Diagnoses({ hospital, consultationId, rows, editable, canResolve, onChanged }: { hospital: Hospital; consultationId: string; rows: Diagnosis[]; editable: boolean; canResolve: boolean; onChanged: () => void }) {
  const [f, setF] = useState({ description: '', icdCode: '', type: 'PROVISIONAL', isPrimary: false });
  const [inError, setInError] = useState<Diagnosis | null>(null);
  const { busy, error, run } = useAction();
  const base = `/hospitals/${hospital.hospitalId}`;
  return (
    <div className="card p-4">
      <h3 className="mb-2 font-semibold text-navy">Diagnoses</h3>
      <ErrorBox error={error} />
      {rows.length === 0 ? <p className="text-sm text-muted">None recorded.</p> : (
        <ul className="divide-y divide-line text-sm">{rows.map((d) => (
          <li key={d.id} className={`flex items-center justify-between gap-2 py-1.5 ${d.status === 'ENTERED_IN_ERROR' ? 'text-muted line-through' : ''}`}>
            <span>{d.isPrimary ? <span className="badge mr-1 bg-primary-subtle text-primary">Primary</span> : null}{d.description}{d.icdCode ? <span className="ml-1 font-mono text-xs text-muted">{d.icdCode}</span> : null}<span className="ml-2 text-xs text-muted">{titleCase(d.type)}{d.status !== 'ACTIVE' ? ` · ${titleCase(d.status)}` : ''}</span></span>
            {canResolve && d.status === 'ACTIVE' ? <span className="flex gap-1">
              {!editable ? <button className="btn-ghost h-7 px-2 text-xs" disabled={busy} onClick={() => run(async () => { await api(`${base}/diagnoses/${d.id}`, { method: 'PATCH', body: { status: 'RESOLVED' } }); onChanged(); })}>Resolved</button> : null}
              <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setInError(d)}>Entered in error</button>
            </span> : null}
          </li>
        ))}</ul>
      )}
      {editable ? (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`${base}/consultations/${consultationId}/diagnoses`, { body: { description: f.description, icdCode: f.icdCode || undefined, type: f.type, isPrimary: f.isPrimary } }); setF({ description: '', icdCode: '', type: 'PROVISIONAL', isPrimary: false }); onChanged(); }); }}>
          <div className="min-w-56 flex-1"><Field label="Diagnosis" name="dx" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required /></div>
          <div className="w-28"><Field label="ICD-10" name="icd" value={f.icdCode} onChange={(e) => setF({ ...f, icdCode: e.target.value })} placeholder="I10" /></div>
          <div className="w-36"><Select label="Type" name="dxtype" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="PROVISIONAL">Provisional</option><option value="FINAL">Final</option><option value="DIFFERENTIAL">Differential</option></Select></div>
          <label className="flex h-9 items-center gap-1 text-xs"><input type="checkbox" checked={f.isPrimary} onChange={(e) => setF({ ...f, isPrimary: e.target.checked })} /> Primary</label>
          <button className="btn-secondary h-9" disabled={busy || f.description.trim().length < 2}>Add</button>
        </form>
      ) : null}
      {inError ? <ReasonDialog title="Diagnosis entered in error" label="Reason" onClose={() => setInError(null)} submit={(reason) => api(`${base}/diagnoses/${inError.id}`, { method: 'PATCH', body: { status: 'ENTERED_IN_ERROR', statusReason: reason } })} onDone={() => { setInError(null); onChanged(); }} /> : null}
    </div>
  );
}

function Notes({ hospital, visitId, notes, canWrite, onChanged }: { hospital: Hospital; visitId: string; notes: WS['notes']; canWrite: boolean; onChanged: () => void }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  return (
    <div className="card p-4 text-sm">
      <h3 className="mb-2 font-semibold text-navy">Notes</h3>
      <ErrorBox error={error} />
      {notes.length ? <ul className="mb-2 space-y-2">{notes.map((n) => <li key={n.id} className={n.addendumToId ? 'ml-3 border-l-2 border-line pl-2' : ''}><p className="whitespace-pre-wrap">{n.text}</p><p className="text-xs text-muted">{n.author}, {fmtDateTime(n.createdAt)}</p></li>)}</ul> : <p className="mb-2 text-muted">No notes.</p>}
      {canWrite ? (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/hospitals/${hospital.hospitalId}/visits/${visitId}/notes`, { body: { text } }); setText(''); onChanged(); }); }}>
          <textarea className="field-input h-16 py-2" aria-label="New note" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note (cannot be edited later)" />
          <button className="btn-secondary mt-2 h-8 px-3 text-xs" disabled={busy || !text.trim()}>Add note</button>
        </form>
      ) : null}
    </div>
  );
}

function ReasonDialog({ title, label, onClose, submit, onDone }: { title: string; label: string; onClose: () => void; submit: (reason: string) => Promise<unknown>; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => submit(reason))) !== undefined) onDone(); }}>
        <ErrorBox error={error} />
        <Field label={label} name="reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} autoFocus />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function FinalizeDialog({ base, consultationId, draft, onClose, onDone }: { base: string; consultationId: string; draft: Prescription | null; onClose: () => void; onDone: (sent: { tokens: number[]; waiting: number }) => void }) {
  const [release, setRelease] = useState(true);
  const [closeAnyway, setCloseAnyway] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Modal title="Close the patient's file" onClose={onClose}>
      <ErrorBox error={error} />
      <p className="my-3 text-sm">This completes the visit. Later changes are amendments with a reason; the original stays on record.</p>
      {draft ? <div className="mb-3 rounded-md bg-canvas px-3 py-2 text-sm"><p className="font-medium text-navy">These medicines go to the pharmacy now:</p><ul className="list-disc pl-5">{draft.items.map((i) => <li key={i.id}>{i.medicineName} {i.strength} · {i.frequency}{i.durationDays ? ` · ${i.durationDays} days` : ''}</li>)}</ul></div> : null}
      {error instanceof ApiError && error.code === 'ALLERGY_CONFLICT' ? <p className="mb-3 text-sm">Go back, then change the medicine, or click <b>Finalize prescription</b> to record why it is safe.</p> : null}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={release} onChange={(e) => setRelease(e.target.checked)} /> Show the summary (complaint, assessment, plan, instructions and diagnoses) to the patient in their portal and by email</label>
      {error instanceof ApiError && error.code === 'TESTS_PENDING' ? <label className="mt-2 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={closeAnyway} onChange={(e) => setCloseAnyway(e.target.checked)} /> Close the visit without waiting for the pending tests or scans</label> : null}
      <div className="mt-4 flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Back</button><button className="btn-primary" disabled={busy} onClick={async () => { const r = await run(() => api<{ pharmacy: { tokens: number[]; waiting: number } }>(`${base}/consultations/${consultationId}/finalize`, { body: { releasedToPatient: release, closeWithPendingTests: closeAnyway, finalizePrescription: Boolean(draft) } })); if (r) onDone(r.pharmacy); }}>{busy ? 'Closing…' : draft ? 'Close & send to pharmacy' : 'Close file'}</button></div>
    </Modal>
  );
}

function AmendDialog({ base, c, onClose, onDone }: { base: string; c: NonNullable<WS['consultation']>; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<Record<string, string>>(Object.fromEntries(SECTIONS.map(([k]) => [k, (c[k] as string | null) ?? ''])));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const changed = Object.fromEntries(SECTIONS.filter(([k]) => (form[k] ?? '') !== ((c[k] as string | null) ?? '')).map(([k]) => [k, form[k] || null]));
    if ((await run(() => api(`${base}/consultations/${c.id}/amend`, { body: { ...changed, reason } }))) !== undefined) onDone();
  }
  return (
    <Modal title={`Amend consultation (version ${c.version + 1})`} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <ErrorBox error={error} />
        {SECTIONS.map(([k, label]) => <div key={k}><label className="field-label" htmlFor={`am-${k}`}>{label}</label><textarea id={`am-${k}`} rows={2} className="field-input h-auto py-2" value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></div>)}
        <Field label="Reason for the amendment" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save amendment</button></div>
      </form>
    </Modal>
  );
}

function HealthDialog({ base, patient, onClose, onDone }: { base: string; patient: WS['patient']; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(() => healthForm(patient.healthProfile));
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Health questions: ${patient.fullName}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        const p = healthProblem(f);
        setProblem(p);
        if (!p && (await run(() => api(`${base}/patients/${patient.id}/health-profile`, { method: 'PUT', body: healthBody(f) ?? {} }))) !== undefined) onDone();
      }}>
        <HealthQuestions value={f} onChange={setF} pregnancy={askPregnancy(patient.gender, patient.dateOfBirth)} />
        <ErrorBox error={error} />
        {problem ? <p role="alert" className="text-sm text-critical">{problem}</p> : null}
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save answers</button></div>
      </form>
    </Modal>
  );
}

function AllergyDialog({ base, allergen, patientId, onClose, onDone }: { base: string; allergen: string; patientId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ allergen, category: 'DRUG', reaction: '', severity: 'UNKNOWN' });
  const { busy, error, run } = useAction();
  return (
    <Modal title="Add allergy" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api(`${base}/patients/${patientId}/allergies`, { body: { ...f, reaction: f.reaction || undefined } }))) !== undefined) onDone(); }}>
        <ErrorBox error={error} />
        <Field label="Allergen" name="allergen" value={f.allergen} onChange={(e) => setF({ ...f, allergen: e.target.value })} required autoFocus placeholder="e.g. Penicillin" />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Type" name="category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="DRUG">Drug</option><option value="FOOD">Food</option><option value="ENVIRONMENT">Environment</option><option value="OTHER">Other</option></Select>
          <Select label="Severity" name="severity" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option value="UNKNOWN">Unknown</option><option value="MILD">Mild</option><option value="MODERATE">Moderate</option><option value="SEVERE">Severe</option></Select>
        </div>
        <Field label="Reaction (optional)" name="reaction" value={f.reaction} onChange={(e) => setF({ ...f, reaction: e.target.value })} />
        <p className="text-xs text-muted">Allergies are shown at every Lumio hospital for safety.</p>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function HistoryDialog({ base, patientId, onClose, onDone }: { base: string; patientId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ type: 'CONDITION', description: '', since: '' });
  const { busy, error, run } = useAction();
  return (
    <Modal title="Add medical history" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api(`${base}/patients/${patientId}/medical-history`, { body: { ...f, since: f.since || undefined } }))) !== undefined) onDone(); }}>
        <ErrorBox error={error} />
        <Select label="Type" name="type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="CONDITION">Condition</option><option value="SURGERY">Surgery</option><option value="FAMILY">Family history</option><option value="SOCIAL">Social history</option><option value="MEDICATION">Regular medication</option></Select>
        <Field label="Description" name="description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required autoFocus />
        <Field label="Since (optional)" name="since" value={f.since} onChange={(e) => setF({ ...f, since: e.target.value })} placeholder="e.g. 2019" />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function FollowUpDialog({ base, visitId, onClose, onDone }: { base: string; visitId: string; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState('');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="Plan a follow-up" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api(`${base}/visits/${visitId}/follow-up`, { body: { recommendedDate: date, notes: notes || undefined } }))) !== undefined) onDone(); }}>
        <ErrorBox error={error} />
        <Field label="Recommended date" name="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required min={new Date().toISOString().slice(0, 10)} />
        <Field label="Notes (optional)" name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Review BP and blood sugar" />
        <p className="text-xs text-muted">Reception sees planned follow-ups and books them into your schedule.</p>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Plan follow-up</button></div>
      </form>
    </Modal>
  );
}

function ReferralDialog({ hospital, visitId, myStaffId, onClose, onDone }: { hospital: Hospital; visitId: string; myStaffId: string; onClose: () => void; onDone: () => void }) {
  const [doctors, setDoctors] = useState<Array<{ staffId: string; fullName: string; specialization: string }>>([]);
  const [depts, setDepts] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [f, setF] = useState({ target: '', externalFacility: '', reason: '', urgency: 'ROUTINE' });
  const { busy, error, run } = useAction();
  useEffect(() => {
    api<typeof doctors>(`/hospitals/${hospital.hospitalId}/doctors`).then((d) => setDoctors(d.filter((x) => x.staffId !== myStaffId))).catch(() => undefined);
    api<typeof depts>(`/hospitals/${hospital.hospitalId}/departments`).then((d) => setDepts(d.filter((x) => x.type === 'CLINICAL'))).catch(() => undefined);
  }, [hospital.hospitalId, myStaffId]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const [kind, id] = f.target.split(':');
    const body = { reason: f.reason, urgency: f.urgency, ...(kind === 'doc' ? { toDoctorStaffId: id } : kind === 'dept' ? { toDepartmentId: id } : { externalFacility: f.externalFacility }) };
    if ((await run(() => api(`/hospitals/${hospital.hospitalId}/visits/${visitId}/referrals`, { body }))) !== undefined) onDone();
  }
  return (
    <Modal title="Refer patient" onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <ErrorBox error={error} />
        <Select label="Refer to" name="target" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} required>
          <option value="">Choose…</option>
          <optgroup label="Doctor">{doctors.map((d) => <option key={d.staffId} value={`doc:${d.staffId}`}>{d.fullName} — {d.specialization}</option>)}</optgroup>
          <optgroup label="Department">{depts.map((d) => <option key={d.id} value={`dept:${d.id}`}>{d.name}</option>)}</optgroup>
          <option value="ext:">Outside facility…</option>
        </Select>
        {f.target === 'ext:' ? <Field label="Facility" name="ext" value={f.externalFacility} onChange={(e) => setF({ ...f, externalFacility: e.target.value })} required /> : null}
        <Field label="Reason" name="reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={5} />
        <Select label="Urgency" name="urgency" value={f.urgency} onChange={(e) => setF({ ...f, urgency: e.target.value })}><option value="ROUTINE">Routine</option><option value="URGENT">Urgent</option></Select>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Refer</button></div>
      </form>
    </Modal>
  );
}
