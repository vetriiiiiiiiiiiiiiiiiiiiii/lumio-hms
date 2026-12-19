import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { Doctor } from '../../lib/types';
import { Empty, ErrorBox, Field, Modal, PageHeader, Select, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';

interface Schedule { id: string; dayOfWeek: number; startTime: string; endTime: string; slotMinutes: number; capacity: number; validFrom: string; validTo: string | null; department: { id: string; name: string } }
interface Exception { id: string; type: 'UNAVAILABLE' | 'EXTRA_HOURS'; date: string; startTime: string | null; endTime: string | null; reason: string | null; slotMinutes: number | null }
interface StaffRow { id: string; fullName: string; designation: string | null; departments: Array<{ id: string; name: string }>; roles: Array<{ code: string }> }
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Doctor profiles, weekly OPD sessions, leave and extra hours. */
export function Doctors({ hospital }: { hospital: Hospital }) {
  const [doctors, setDoctors] = useState<Doctor[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const base = `/hospitals/${hospital.hospitalId}/doctors`;
  const can = new Set(hospital.permissions);
  const load = useCallback(() => api<Doctor[]>(base).then((d) => { setDoctors(d); setSelected((cur) => cur ?? d[0]?.staffId ?? null); }).catch(setError), [base]);
  useEffect(() => { void load(); }, [load]);
  const doctor = doctors?.find((d) => d.staffId === selected);

  return (
    <div className="max-w-6xl">
      <PageHeader title="Doctors & schedules" subtitle="OPD sessions generate the bookable slots used by reception, the website and phone booking."
        actions={can.has('staff.manage') ? <button className="btn-secondary" onClick={() => setAdding(true)}>Set up a doctor</button> : null} />
      <ErrorBox error={error} />
      <div className="grid gap-4 md:grid-cols-[260px_1fr]">
        <div className="card overflow-hidden">
          {doctors === null ? <div className="h-40 animate-pulse" /> : doctors.length === 0 ? <Empty title="No doctors yet" body="Add a staff member with the Doctor role, then set up their profile here." /> : (
            <ul className="divide-y divide-line">{doctors.map((d) => (
              <li key={d.staffId}><button onClick={() => setSelected(d.staffId)} className={`w-full px-4 py-2.5 text-left ${d.staffId === selected ? 'bg-primary-subtle' : 'hover:bg-canvas'}`}>
                <span className="block font-medium text-navy">{d.fullName}</span>
                <span className="block text-xs text-muted">{d.specialization}{d.isAcceptingAppointments ? '' : ' · not taking appointments'}</span>
              </button></li>
            ))}</ul>
          )}
        </div>
        {doctor ? <DoctorDetail key={doctor.staffId} hospital={hospital} doctor={doctor} onChanged={load} /> : null}
      </div>
      {adding ? <SetupDoctor hospital={hospital} onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); setSelected(id); void load(); }} /> : null}
    </div>
  );
}

function DoctorDetail({ hospital, doctor, onChanged }: { hospital: Hospital; doctor: Doctor; onChanged: () => void }) {
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [exceptions, setExceptions] = useState<Exception[] | null>(null);
  const [modal, setModal] = useState<null | 'session' | 'leave' | 'extra' | 'profile'>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const can = new Set(hospital.permissions);
  const base = `/hospitals/${hospital.hospitalId}/doctors/${doctor.staffId}`;
  const load = useCallback(() => {
    api<Schedule[]>(`${base}/schedules`).then(setSchedules).catch(() => setSchedules([]));
    api<Exception[]>(`${base}/exceptions`).then(setExceptions).catch(() => setExceptions([]));
  }, [base]);
  useEffect(() => { load(); }, [load]);
  const act = useAction();

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-navy">{doctor.fullName}</h2>
            <p className="text-sm text-muted">{doctor.specialization}{doctor.qualifications ? ` · ${doctor.qualifications}` : ''}{doctor.registrationNumber ? ` · Reg. ${doctor.registrationNumber}` : ''}</p>
            <p className="mt-1 text-sm">{doctor.departments.map((d) => d.name).join(', ')}{doctor.consultationFee ? ` · Fee ₹${doctor.consultationFee}` : ''}</p>
          </div>
          {can.has('staff.manage') ? <button className="btn-secondary" onClick={() => setModal('profile')}>Edit profile</button> : null}
        </div>
      </div>
      {notice ? <div className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm">{notice}</div> : null}
      <ErrorBox error={act.error} />
      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3"><h3 className="font-semibold text-navy">Weekly OPD sessions</h3>{can.has('schedule.manage') ? <button className="btn-primary h-8 px-3 text-xs" onClick={() => setModal('session')}>Add session</button> : null}</div>
        {schedules === null ? <div className="h-20 animate-pulse" /> : schedules.length === 0 ? <Empty title="No sessions" body="Without a session there are no slots to book." /> : (
          <table className="data"><thead><tr><th>Day</th><th>Time</th><th>Slot</th><th>Per slot</th><th>Department</th><th>Valid</th>{can.has('schedule.manage') ? <th /> : null}</tr></thead>
            <tbody>{schedules.map((s) => (
              <tr key={s.id}><td>{DAYS[s.dayOfWeek]}</td><td>{s.startTime}–{s.endTime}</td><td>{s.slotMinutes} min</td><td>{s.capacity}</td><td>{s.department.name}</td><td className="text-xs">{s.validFrom}{s.validTo ? ` to ${s.validTo}` : ' onwards'}</td>
                {can.has('schedule.manage') ? <td className="text-right"><button className="btn-ghost h-8 px-2 text-xs" disabled={act.busy} onClick={() => window.confirm('Stop this session? Booked appointments are kept and must be moved by reception.') && act.run(async () => { const r = await api<{ affectedAppointments: number }>(`${base}/schedules/${s.id}`, { method: 'DELETE' }); setNotice(r.affectedAppointments ? `${r.affectedAppointments} upcoming appointment(s) with this doctor still exist. Check them in Appointments.` : null); load(); })}>Remove</button></td> : null}
              </tr>
            ))}</tbody></table>
        )}
      </div>
      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3"><h3 className="font-semibold text-navy">Leave and extra hours</h3>
          {can.has('schedule.manage') ? <span className="flex gap-2"><button className="btn-secondary h-8 px-3 text-xs" onClick={() => setModal('leave')}>Add leave</button><button className="btn-secondary h-8 px-3 text-xs" onClick={() => setModal('extra')}>Add extra hours</button></span> : null}</div>
        {exceptions === null ? <div className="h-16 animate-pulse" /> : exceptions.length === 0 ? <p className="px-5 py-4 text-sm text-muted">None planned.</p> : (
          <table className="data"><thead><tr><th>Date</th><th>Type</th><th>Time</th><th>Reason</th>{can.has('schedule.manage') ? <th /> : null}</tr></thead>
            <tbody>{exceptions.map((e) => (
              <tr key={e.id}><td>{e.date}</td><td>{e.type === 'UNAVAILABLE' ? <span className="badge bg-critical/10 text-critical">Leave</span> : <span className="badge bg-success/10 text-success">Extra hours</span>}</td><td>{e.startTime ? `${e.startTime}–${e.endTime}` : 'Whole day'}</td><td>{e.reason ?? '—'}</td>
                {can.has('schedule.manage') ? <td className="text-right"><button className="btn-ghost h-8 px-2 text-xs" disabled={act.busy} onClick={() => act.run(async () => { await api(`${base}/exceptions/${e.id}`, { method: 'DELETE' }); load(); })}>Remove</button></td> : null}
              </tr>
            ))}</tbody></table>
        )}
      </div>
      {modal === 'session' ? <AddSession base={base} doctor={doctor} onClose={() => setModal(null)} onSaved={() => { setModal(null); load(); }} /> : null}
      {modal === 'leave' || modal === 'extra' ? <AddException base={base} doctor={doctor} type={modal === 'leave' ? 'UNAVAILABLE' : 'EXTRA_HOURS'} onClose={() => setModal(null)} onSaved={(n) => { setModal(null); setNotice(n); load(); }} /> : null}
      {modal === 'profile' ? <ProfileDialog hospital={hospital} staffId={doctor.staffId} doctor={doctor} onClose={() => setModal(null)} onSaved={() => { setModal(null); onChanged(); }} /> : null}
    </div>
  );
}

function AddSession({ base, doctor, onClose, onSaved }: { base: string; doctor: Doctor; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ departmentId: doctor.departments[0]?.id ?? '', days: [1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '13:00', slotMinutes: 15, capacity: 1, validFrom: new Date().toISOString().slice(0, 10), validTo: '' });
  const { busy, error, run } = useAction();
  const toggle = (d: number) => setF({ ...f, days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d].sort() });
  return (
    <Modal title="Add weekly session" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`${base}/schedules`, { body: { departmentId: f.departmentId, daysOfWeek: f.days, startTime: f.startTime, endTime: f.endTime, slotMinutes: Number(f.slotMinutes), capacity: Number(f.capacity), validFrom: f.validFrom, validTo: f.validTo || undefined } })) !== undefined) onSaved(); }}>
        <ErrorBox error={error} />
        {doctor.departments.length === 0 ? <p className="text-sm text-critical">Assign this doctor to a department in Staff & roles first.</p> : null}
        <Select label="Department" name="dept" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>{doctor.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
        <fieldset><legend className="field-label">Days</legend><div className="flex flex-wrap gap-1">{DAYS.map((d, i) => <button type="button" key={d} onClick={() => toggle(i)} aria-pressed={f.days.includes(i)} className={`rounded-md border px-3 py-1.5 text-sm ${f.days.includes(i) ? 'border-primary bg-primary-subtle text-primary' : 'border-line'}`}>{d}</button>)}</div></fieldset>
        <div className="grid grid-cols-2 gap-4"><Field label="Starts" name="start" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} required /><Field label="Ends" name="end" type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} required /></div>
        <div className="grid grid-cols-2 gap-4"><Field label="Slot length (minutes)" name="slot" type="number" min={5} max={240} value={f.slotMinutes} onChange={(e) => setF({ ...f, slotMinutes: Number(e.target.value) })} required /><Field label="Patients per slot" name="cap" type="number" min={1} max={100} value={f.capacity} onChange={(e) => setF({ ...f, capacity: Number(e.target.value) })} required hint="1 for fixed appointments" /></div>
        <div className="grid grid-cols-2 gap-4"><Field label="From" name="from" type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required /><Field label="Until (optional)" name="to" type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></div>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !f.days.length || !f.departmentId}>{busy ? 'Saving…' : 'Add session'}</button></div>
      </form>
    </Modal>
  );
}

function AddException({ base, doctor, type, onClose, onSaved }: { base: string; doctor: Doctor; type: 'UNAVAILABLE' | 'EXTRA_HOURS'; onClose: () => void; onSaved: (notice: string | null) => void }) {
  const [f, setF] = useState({ date: '', wholeDay: type === 'UNAVAILABLE', startTime: '09:00', endTime: '13:00', reason: '', departmentId: doctor.departments[0]?.id ?? '', slotMinutes: 15 });
  const { busy, error, run } = useAction();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = type === 'UNAVAILABLE'
      ? { type, date: f.date, ...(f.wholeDay ? {} : { startTime: f.startTime, endTime: f.endTime }), reason: f.reason || undefined }
      : { type, date: f.date, departmentId: f.departmentId, startTime: f.startTime, endTime: f.endTime, slotMinutes: Number(f.slotMinutes), reason: f.reason || undefined };
    const r = await run(() => api<{ affectedAppointments?: Array<{ appointmentNumber: string }> }>(`${base}/exceptions`, { body }));
    if (r) onSaved(r.affectedAppointments?.length ? `${r.affectedAppointments.length} booked appointment(s) fall in this leave (${r.affectedAppointments.map((a) => a.appointmentNumber).join(', ')}). Reschedule them from Appointments.` : null);
  }
  return (
    <Modal title={type === 'UNAVAILABLE' ? 'Add leave' : 'Add extra hours'} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <ErrorBox error={error} />
        <Field label="Date" name="date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required />
        {type === 'UNAVAILABLE' ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.wholeDay} onChange={(e) => setF({ ...f, wholeDay: e.target.checked })} /> Whole day</label> : (
          <Select label="Department" name="dept" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>{doctor.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
        )}
        {!f.wholeDay ? <div className="grid grid-cols-2 gap-4"><Field label="From" name="s" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} required /><Field label="To" name="e" type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} required /></div> : null}
        {type === 'EXTRA_HOURS' ? <Field label="Slot length (minutes)" name="slot" type="number" min={5} max={240} value={f.slotMinutes} onChange={(e) => setF({ ...f, slotMinutes: Number(e.target.value) })} /> : null}
        <Field label="Reason (optional)" name="reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

function ProfileDialog({ hospital, staffId, doctor, onClose, onSaved }: { hospital: Hospital; staffId: string; doctor?: Doctor; onClose: () => void; onSaved: (staffId: string) => void }) {
  const [f, setF] = useState({ specialization: doctor?.specialization ?? '', qualifications: doctor?.qualifications ?? '', registrationNumber: doctor?.registrationNumber ?? '', consultationFee: doctor?.consultationFee ?? '', isAcceptingAppointments: doctor?.isAcceptingAppointments ?? true });
  const { busy, error, run } = useAction();
  return (
    <Modal title="Doctor profile" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/hospitals/${hospital.hospitalId}/doctors/${staffId}/profile`, { method: 'PUT', body: { specialization: f.specialization, qualifications: f.qualifications || undefined, registrationNumber: f.registrationNumber || undefined, consultationFee: f.consultationFee === '' ? undefined : Number(f.consultationFee), isAcceptingAppointments: f.isAcceptingAppointments } })) !== undefined) onSaved(staffId); }}>
        <ErrorBox error={error} />
        <Field label="Specialization" name="spec" value={f.specialization} onChange={(e) => setF({ ...f, specialization: e.target.value })} required autoFocus />
        <Field label="Qualifications" name="qual" value={f.qualifications} onChange={(e) => setF({ ...f, qualifications: e.target.value })} placeholder="MBBS, MD" />
        <div className="grid grid-cols-2 gap-4"><Field label="Medical council reg. no." name="reg" value={f.registrationNumber} onChange={(e) => setF({ ...f, registrationNumber: e.target.value })} /><Field label="Consultation fee (₹)" name="fee" type="number" min={0} value={f.consultationFee} onChange={(e) => setF({ ...f, consultationFee: e.target.value })} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isAcceptingAppointments} onChange={(e) => setF({ ...f, isAcceptingAppointments: e.target.checked })} /> Taking appointments</label>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button></div>
      </form>
    </Modal>
  );
}

/** Pick a staff member with the Doctor role who has no profile yet. */
function SetupDoctor({ hospital, onClose, onSaved }: { hospital: Hospital; onClose: () => void; onSaved: (staffId: string) => void }) {
  const [staff, setStaff] = useState<StaffRow[] | null>(null);
  const [picked, setPicked] = useState('');
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ items: StaffRow[] }>(`/hospitals/${hospital.hospitalId}/staff?pageSize=100`).then((r) => setStaff(r.items.filter((s) => s.roles.some((x) => x.code === 'DOCTOR')))).catch(setError);
  }, [hospital.hospitalId]);
  if (picked) return <ProfileDialog hospital={hospital} staffId={picked} onClose={onClose} onSaved={onSaved} />;
  return (
    <Modal title="Set up a doctor" onClose={onClose}>
      <ErrorBox error={error} />
      <p className="mb-3 text-sm text-muted">Staff members with the Doctor role. Add new staff in Staff & roles.</p>
      {staff === null ? <div className="h-20 animate-pulse" /> : staff.length === 0 ? <p className="text-sm">No staff with the Doctor role yet.</p> : (
        <ul className="divide-y divide-line rounded-md border border-line">{staff.map((s) => (
          <li key={s.id}><button className="w-full px-3 py-2 text-left hover:bg-canvas" onClick={() => setPicked(s.id)}><span className="font-medium">{s.fullName}</span><span className="block text-xs text-muted">{s.designation ?? ''} {s.departments.map((d) => d.name).join(', ')}</span></button></li>
        ))}</ul>
      )}
    </Modal>
  );
}
