import { useCallback, useEffect, useRef, useState } from 'react';
import { SavedCopy } from '../../components/SavedCopy';
import { useLiveRefresh } from '../../lib/live';
import { api, ApiError, download, upload } from '../../lib/api';
import { PRIORITY_BADGE, type Priority, type RadOrder } from '../../lib/diagnostics';
import { age, Empty, ErrorBox, fmtDateTime, Modal, PageHeader, Select, Tabs, titleCase, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

type Status = 'open' | 'ORDERED' | 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'REPORTED' | 'VERIFIED';
interface Row { id: string; orderNumber: string; status: string; priority: Priority; serviceName: string; modality: string; durationMinutes: number; scheduledAt: string | null; createdAt: string; clinicalIndication: string | null; patient: { fullName: string; globalPatientId: string; dateOfBirth: string; gender: string | null }; orderedBy: string; technician: string | null; radiologist: string | null }
const MODALITIES = ['XRAY', 'ULTRASOUND', 'CT', 'MRI', 'MAMMOGRAPHY', 'FLUOROSCOPY', 'OTHER'];

/** Imaging worklist: urgent first; schedule, perform, report, verify. PACS viewing is not integrated. */
export function Radiology({ hospital }: { hospital: Hospital }) {
  const [status, setStatus] = useState<Status>('open');
  const [modality, setModality] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const base = `/hospitals/${hospital.hospitalId}`;
  const load = useCallback(() => api<Row[]>(`${base}/radiology/worklist?status=${status}${modality ? `&modality=${modality}` : ''}`).then((r) => { setRows(r); setError(null); }).catch(setError), [base, status, modality]);
  useLiveRefresh(['radiology'], load);
  useEffect(() => {
    setRows(null);
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);
  return (
    <div className="max-w-6xl">
      <PageHeader
        title="Radiology"
        subtitle="STAT and urgent examinations first. Images are attached as files; there is no PACS viewer yet."
        actions={<select className="field-input w-44" aria-label="Modality" value={modality} onChange={(e) => setModality(e.target.value)}><option value="">All modalities</option>{MODALITIES.map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}</select>}
      />
      <Tabs value={status} onChange={setStatus} tabs={[{ id: 'open', label: 'Open' }, { id: 'ORDERED', label: 'To schedule' }, { id: 'SCHEDULED', label: 'Scheduled' }, { id: 'IN_PROGRESS', label: 'In progress' }, { id: 'COMPLETED', label: 'To report' }, { id: 'REPORTED', label: 'To verify' }, { id: 'VERIFIED', label: 'Verified' }]} />
      <ErrorBox error={error} />
      <div className="card overflow-hidden">
        {rows === null ? <div className="h-32 animate-pulse" /> : rows.length === 0 ? <Empty title="Nothing here" /> : (
          <table className="data"><thead><tr><th>Examination</th><th>Patient</th><th>When</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((o) => (
              <tr key={o.id}>
                <td><b>{o.serviceName}</b> <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span><span className="block text-xs text-muted"><span className="font-mono">{o.orderNumber}</span> · {o.orderedBy}{o.clinicalIndication ? ` · ${o.clinicalIndication}` : ''}</span></td>
                <td><b>{o.patient.fullName}</b><span className="block text-xs text-muted">{o.patient.globalPatientId} · {age(o.patient.dateOfBirth)} y{o.patient.gender ? ` · ${titleCase(o.patient.gender)}` : ''}</span></td>
                <td className="text-sm">{o.scheduledAt ? fmtDateTime(o.scheduledAt) : <span className="text-muted">Not scheduled</span>}<span className="block text-xs text-muted">{o.durationMinutes} min · {titleCase(o.modality)}</span></td>
                <td className="text-sm">{titleCase(o.status)}{o.technician ? <span className="block text-xs text-muted">{o.technician}</span> : null}</td>
                <td className="text-right"><button className="btn-primary h-8 px-3 text-xs" onClick={() => setOpenId(o.id)}>Open</button></td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {openId ? <RadModal hospital={hospital} id={openId} onClose={() => { setOpenId(null); void load(); }} /> : null}
    </div>
  );
}

function RadModal({ hospital, id, onClose }: { hospital: Hospital; id: string; onClose: () => void }) {
  const [o, setO] = useState<RadOrder | null>(null);
  const [staff, setStaff] = useState<{ technicians: Array<{ staffId: string; fullName: string }>; radiologists: Array<{ staffId: string; fullName: string }> } | null>(null);
  const [sched, setSched] = useState({ at: '', technicianStaffId: '', radiologistStaffId: '', overrideReason: '' });
  const [conflict, setConflict] = useState<string | null>(null);
  const [draft, setDraft] = useState({ findings: '', impression: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const act = useAction();
  const p = hospital.permissions;
  const base = `/hospitals/${hospital.hospitalId}`;
  const take = (r: RadOrder) => {
    setO(r);
    const cur = r.reports.find((x) => x.version === r.reportVersion);
    setDraft({ findings: cur?.findings ?? '', impression: cur?.impression ?? '' });
  };
  useEffect(() => {
    void act.run(async () => take(await api<RadOrder>(`${base}/radiology-orders/${id}`)));
    if (p.includes('radiology.schedule.manage')) api<NonNullable<typeof staff>>(`${base}/radiology/staff`).then(setStaff).catch(() => undefined);
  }, [base, id]);
  const call = (path: string, body: unknown = {}, method?: string) => act.run(async () => take(await api<RadOrder>(`${base}${path}`, { body, method })));
  const reason = (label: string) => {
    const r = window.prompt(label);
    return r && r.trim().length >= 5 ? r.trim() : null;
  };
  const schedule = async () => {
    setConflict(null);
    const body = { scheduledAt: new Date(sched.at).toISOString(), technicianStaffId: sched.technicianStaffId || undefined, radiologistStaffId: sched.radiologistStaffId || undefined, overrideReason: sched.overrideReason || undefined };
    try {
      take(await api<RadOrder>(`${base}/radiology-orders/${id}/schedule`, { body }));
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'SLOT_CONFLICT' || e.code === 'OVERRIDE_NOT_ALLOWED')) setConflict(e.message);
      else act.setError(e);
    }
  };

  if (!o) return <Modal wide title="Examination" onClose={onClose}><ErrorBox error={act.error} /><div className="h-40 animate-pulse" /></Modal>;
  const current = o.reports.find((r) => r.version === o.reportVersion);
  const canWriteReport = p.includes('radiology.report.write') && ['COMPLETED', 'REPORTED'].includes(o.status) && current?.status !== 'FINAL';
  return (
    <Modal wide title={`${o.orderNumber} · ${o.service.name}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-muted"><b className="text-ink">{o.patient.fullName}</b> {o.patient.globalPatientId} · {age(o.patient.dateOfBirth)} y · ordered by {o.orderedBy.fullName} {fmtDateTime(o.createdAt)} <span className={`badge ${PRIORITY_BADGE[o.priority]}`}>{titleCase(o.priority)}</span>{o.priorityReason ? ` (${o.priorityReason})` : ''}</p>
        {o.clinicalIndication ? <p><span className="text-xs text-muted">Indication: </span>{o.clinicalIndication}</p> : null}
        {o.service.preparationInstructions ? <p className="rounded-md bg-primary-subtle px-3 py-2 text-xs">Preparation: {o.service.preparationInstructions}</p> : null}
        <ErrorBox error={act.error} />
        <p>Status: <b>{titleCase(o.status)}</b>{o.scheduledAt ? ` · ${fmtDateTime(o.scheduledAt)}` : ''}{o.technician ? ` · technician ${o.technician.fullName}` : ''}{o.radiologist ? ` · radiologist ${o.radiologist.fullName}` : ''}{o.scheduleOverrideReason ? <span className="block text-xs text-warning">Fitted into an occupied slot: {o.scheduleOverrideReason}</span> : null}</p>

        {p.includes('radiology.schedule.manage') && ['ORDERED', 'SCHEDULED'].includes(o.status) ? (
          <div className="rounded-md border border-line p-3">
            <p className="mb-2 font-semibold text-navy">{o.status === 'SCHEDULED' ? 'Reschedule' : 'Schedule'}</p>
            <div className="grid grid-cols-3 gap-2">
              <div><label className="field-label" htmlFor="rad-at">Date and time</label><input id="rad-at" type="datetime-local" className="field-input" value={sched.at} onChange={(e) => setSched({ ...sched, at: e.target.value })} /></div>
              <Select label="Technician" name="tech" value={sched.technicianStaffId} onChange={(e) => setSched({ ...sched, technicianStaffId: e.target.value })}><option value="">—</option>{staff?.technicians.map((s) => <option key={s.staffId} value={s.staffId}>{s.fullName}</option>)}</Select>
              <Select label="Radiologist" name="rad" value={sched.radiologistStaffId} onChange={(e) => setSched({ ...sched, radiologistStaffId: e.target.value })}><option value="">—</option>{staff?.radiologists.map((s) => <option key={s.staffId} value={s.staffId}>{s.fullName}</option>)}</Select>
            </div>
            {conflict ? (
              <div className="mt-2 rounded-md bg-warning/10 p-2 text-xs">
                <p>{conflict}</p>
                {o.priority !== 'ROUTINE' ? <input className="field-input mt-1 h-8" placeholder="Reason to fit this urgent examination in anyway" aria-label="Override reason" value={sched.overrideReason} onChange={(e) => setSched({ ...sched, overrideReason: e.target.value })} /> : <p className="mt-1">Choose another time, or raise the priority first if this is urgent.</p>}
              </div>
            ) : null}
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <button className="btn-ghost h-8 px-3 text-xs" onClick={() => { const r = reason('Reason for changing the priority'); const pr = window.prompt('New priority: ROUTINE, URGENT or STAT', o.priority === 'ROUTINE' ? 'URGENT' : 'ROUTINE')?.toUpperCase(); if (r && pr && ['ROUTINE', 'URGENT', 'STAT'].includes(pr)) void call(`/radiology-orders/${o.id}/priority`, { priority: pr, reason: r }); }}>Change priority</button>
              <button className="btn-ghost h-8 px-3 text-xs" onClick={() => { const r = reason('Why cancel this examination?'); if (r) void call(`/radiology-orders/${o.id}/cancel`, { reason: r }); }}>Cancel examination</button>
              <button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => call(`/radiology-orders/${o.id}/start`, {})}>Patient here — start now</button>
              <button className="btn-primary h-8 px-3 text-xs" disabled={act.busy || !sched.at} onClick={() => act.run(schedule)}>Save schedule</button>
            </div>
          </div>
        ) : null}

        {p.includes('radiology.schedule.manage') && o.status === 'IN_PROGRESS' ? <div className="flex justify-end"><button className="btn-primary" disabled={act.busy} onClick={() => call(`/radiology-orders/${o.id}/complete`)}>Examination done</button></div> : null}

        <div className="rounded-md border border-line p-3">
          <div className="flex items-center justify-between"><p className="font-semibold text-navy">Images and files</p>
            {(p.includes('radiology.schedule.manage') || p.includes('radiology.report.write')) && ['IN_PROGRESS', 'COMPLETED', 'REPORTED', 'VERIFIED'].includes(o.status) ? (
              <>
                <input ref={fileRef} type="file" className="hidden" accept="application/pdf,image/jpeg,image/png,application/dicom,.dcm" onChange={(e) => { const f = e.target.files?.[0]; if (f) void act.run(async () => take(await upload<RadOrder>(`${base}/radiology-orders/${o.id}/attachments`, f.type ? f : new File([f], f.name, { type: 'application/dicom' })))); e.target.value = ''; }} />
                <button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => fileRef.current?.click()}>Attach file</button>
              </>
            ) : null}
          </div>
          <PacsStudies base={base} orderId={o.id} />
          {o.attachments.length ? <ul className="mt-1 space-y-0.5">{o.attachments.map((a) => <li key={a.id}><button className="text-primary underline" onClick={() => act.run(() => download(`${base}/radiology-attachments/${a.id}/download`, a.fileName))}>{a.fileName}</button> <span className="text-xs text-muted">{Math.ceil(a.sizeBytes / 1024)} KB · {a.uploadedBy}</span></li>)}</ul> : <p className="text-xs text-muted">None. PDF, JPEG, PNG or DICOM.</p>}
        </div>

        <div className="rounded-md border border-line p-3">
          <div className="flex items-center justify-between"><p className="font-semibold text-navy">Report{o.reportNumber ? ` · ${o.reportNumber}` : ''}{o.reportVersion > 1 ? ` · version ${o.reportVersion}` : ''}</p>{o.reportNumber ? <SavedCopy hospitalId={hospital.hospitalId} sourceId={o.id} kind="RADIOLOGY_REPORT" className="btn-ghost text-xs" /> : null}
            {o.status === 'VERIFIED' && p.includes('radiology.report.write') ? <button className="btn-ghost h-7 px-2 text-xs" onClick={() => { const r = reason('Reason for the correction (kept on record)'); if (r) void call(`/radiology-orders/${o.id}/correct`, { reason: r }); }}>Correct</button> : null}
          </div>
          {current?.correctionReason ? <p className="text-xs text-warning">Correction: {current.correctionReason}</p> : null}
          {canWriteReport ? (
            <div className="mt-2 space-y-2">
              <div><label className="field-label" htmlFor="findings">Findings</label><textarea id="findings" className="field-input h-32 py-2" value={draft.findings} onChange={(e) => setDraft({ ...draft, findings: e.target.value })} /></div>
              <div><label className="field-label" htmlFor="impression">Impression</label><textarea id="impression" className="field-input h-16 py-2" value={draft.impression} onChange={(e) => setDraft({ ...draft, impression: e.target.value })} /></div>
              <div className="flex justify-end gap-2"><button className="btn-secondary h-8 px-3 text-xs" disabled={act.busy} onClick={() => call(`/radiology-orders/${o.id}/report`, { ...draft }, 'PUT')}>Save draft</button><button className="btn-primary h-8 px-3 text-xs" disabled={act.busy || !draft.impression.trim()} onClick={() => call(`/radiology-orders/${o.id}/report`, { ...draft, submit: true }, 'PUT')}>Submit report</button></div>
            </div>
          ) : current ? (
            <div className="mt-1"><p className="whitespace-pre-wrap">{current.findings}</p><p className="mt-1 font-medium">Impression: {current.impression}</p><p className="mt-1 text-xs text-muted">{titleCase(current.status)} · {current.author}{current.verifiedBy ? ` · verified by ${current.verifiedBy} ${fmtDateTime(current.verifiedAt)}` : ''}</p></div>
          ) : <p className="text-xs text-muted">Not written yet.</p>}
          {o.status === 'REPORTED' && p.includes('radiology.report.verify') ? <div className="mt-2 flex justify-end"><button className="btn-primary" disabled={act.busy} onClick={() => call(`/radiology-orders/${o.id}/verify`)}>Verify and release</button></div> : null}
        </div>
        <div className="flex justify-end"><button className="btn-secondary" onClick={onClose}>Close</button></div>
      </div>
    </Modal>
  );
}

interface PacsStudy { studyInstanceUid: string; studyDate: string | null; description: string | null; modalities: string[]; instances: number | null; viewerUrl: string | null }

/** Studies the imaging archive (PACS) holds for this order. Says plainly when no archive is connected. */
function PacsStudies({ base, orderId }: { base: string; orderId: string }) {
  const [res, setRes] = useState<{ connected: boolean; studies: PacsStudy[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const look = () => {
    setBusy(true);
    setError(null);
    api<{ connected: boolean; studies: PacsStudy[] }>(`${base}/radiology/orders/${orderId}/pacs-studies`).then(setRes, setError).finally(() => setBusy(false));
  };
  return (
    <div className="mt-1 text-xs">
      {!res ? <button className="text-primary underline" disabled={busy} onClick={look}>{busy ? 'Asking the imaging archive…' : 'Find images in the imaging archive (PACS)'}</button> : null}
      {res && !res.connected ? <p className="text-muted">No imaging archive is connected. Your administrator can connect one (DICOMweb).</p> : null}
      {res?.connected && !res.studies.length ? <p className="text-muted">The archive has no studies for this order yet. <button className="text-primary underline" onClick={look}>Check again</button></p> : null}
      {res?.studies.length ? (
        <ul className="space-y-0.5">
          {res.studies.map((s) => (
            <li key={s.studyInstanceUid}>
              {s.viewerUrl ? <a className="text-primary underline" href={s.viewerUrl} target="_blank" rel="noreferrer">{s.description ?? 'Study'}</a> : <span className="text-ink">{s.description ?? 'Study'}</span>}
              <span className="text-muted"> · {[s.modalities.join(', '), s.studyDate, s.instances !== null ? `${s.instances} images` : null].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorBox error={error} />
    </div>
  );
}
