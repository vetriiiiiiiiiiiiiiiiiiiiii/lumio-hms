import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { Appointment, Doctor, PatientSummary } from '../../lib/types';
import { age, ErrorBox, fmtDateTime, Modal, Select, useAction } from '../../components/ui';
import type { Hospital } from '../Workspace';
import { PatientSearch } from './PatientPicker';
import { RegisterPatient } from './RegisterPatient';
import { SlotPicker } from './SlotPicker';

type Channel = 'PHONE' | 'STAFF' | 'WALK_IN';

/** Reception booking: phone call, desk booking or walk-in. Uses the same engine as the portal. */
export function BookAppointment({ hospital, patient: initial, onClose, onBooked, defaultChannel = 'STAFF' }: { hospital: Hospital; patient?: PatientSummary; onClose: () => void; onBooked: (a: Appointment) => void; defaultChannel?: Channel }) {
  const [patient, setPatient] = useState<PatientSummary | null>(initial ?? null);
  const [registering, setRegistering] = useState(false);
  const [doctors, setDoctors] = useState<Doctor[] | null>(null);
  const [doctorId, setDoctorId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [channel, setChannel] = useState<Channel>(defaultChannel);
  const [startAt, setStartAt] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [checkInNow, setCheckInNow] = useState(false);
  const [booked, setBooked] = useState<Appointment | null>(null);
  const { busy, error, run, setError } = useAction();
  const canCheckIn = hospital.permissions.includes('appointment.checkin');

  useEffect(() => {
    api<Doctor[]>(`/hospitals/${hospital.hospitalId}/doctors`).then(setDoctors).catch(setError);
  }, [hospital.hospitalId, setError]);
  const doctor = doctors?.find((d) => d.staffId === doctorId);
  useEffect(() => setDepartmentId(doctor?.departments[0]?.id ?? ''), [doctor]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!patient || !doctor) return;
    const body = channel === 'WALK_IN'
      ? { patientId: patient.id, doctorStaffId: doctor.staffId, departmentId, source: 'WALK_IN', reason: reason || undefined }
      : { patientId: patient.id, doctorStaffId: doctor.staffId, startAt, source: channel, reason: reason || undefined, checkInNow: checkInNow && canCheckIn };
    const a = await run(() => api<Appointment>(`/hospitals/${hospital.hospitalId}/appointments`, { body }));
    if (a) setBooked(a);
  }

  if (registering) return <RegisterPatient hospital={hospital} source={channel === 'PHONE' ? 'PHONE' : 'RECEPTION'} onClose={() => setRegistering(false)} onRegistered={(p) => { setPatient(p); setRegistering(false); }} />;

  if (booked) {
    return (
      <Modal title={booked.status === 'CHECKED_IN' ? 'Patient checked in' : 'Appointment booked'} onClose={() => onBooked(booked)}>
        <div className="space-y-2 text-sm">
          <p className="font-mono text-lg font-semibold text-primary">{booked.appointmentNumber}</p>
          <p><span className="text-muted">Patient:</span> {booked.patient.fullName} ({booked.patient.globalPatientId})</p>
          <p><span className="text-muted">Doctor:</span> {booked.doctor.fullName} · {booked.department.name}</p>
          <p><span className="text-muted">When:</span> {fmtDateTime(booked.startAt)}</p>
          {booked.visit ? <p className="rounded-md bg-primary-subtle px-3 py-2 text-primary">Token <span className="text-lg font-bold">{booked.visit.tokenNumber}</span> · Visit {booked.visit.visitNumber}</p> : null}
          {channel === 'PHONE' ? <p className="text-xs text-muted">Read the reference number to the caller. SMS/email confirmations start once a provider is configured.</p> : null}
        </div>
        <div className="mt-5 flex justify-end"><button className="btn-primary" onClick={() => onBooked(booked)} autoFocus>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal title="Book appointment" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <div>
          <p className="field-label">Patient</p>
          {patient ? (
            <div className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm">
              <span><span className="font-medium text-navy">{patient.fullName}</span> <span className="font-mono text-xs text-muted">{patient.globalPatientId}</span> · {age(patient.dateOfBirth)} y</span>
              {!initial ? <button type="button" className="text-xs text-primary underline" onClick={() => setPatient(null)}>Change</button> : null}
            </div>
          ) : (
            <>
              <PatientSearch hospital={hospital} onPick={setPatient} autoFocus />
              {hospital.permissions.includes('patient.register') ? <button type="button" className="mt-2 text-sm text-primary underline" onClick={() => setRegistering(true)}>New patient? Register</button> : null}
            </>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Select label="Channel" name="channel" value={channel} onChange={(e) => setChannel(e.target.value as Channel)}>
            <option value="PHONE">Phone call</option><option value="STAFF">At the desk</option>{canCheckIn ? <option value="WALK_IN">Walk-in (join today's queue now)</option> : null}
          </Select>
          <Select label="Doctor" name="doctor" value={doctorId} onChange={(e) => setDoctorId(e.target.value)} required>
            <option value="">{doctors === null ? 'Loading…' : doctors.length ? 'Choose a doctor' : 'No doctors set up yet'}</option>
            {doctors?.map((d) => <option key={d.staffId} value={d.staffId} disabled={!d.isAcceptingAppointments}>{d.fullName} — {d.specialization}{d.isAcceptingAppointments ? '' : ' (not taking appointments)'}</option>)}
          </Select>
        </div>
        {doctor && channel === 'WALK_IN' && doctor.departments.length > 1 ? (
          <Select label="Department" name="department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            {doctor.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        ) : null}
        {doctor && channel !== 'WALK_IN' ? <div><p className="field-label">Slot</p><SlotPicker hospital={hospital} doctorStaffId={doctor.staffId} value={startAt} onChange={setStartAt} /></div> : null}
        <div><label className="field-label" htmlFor="reason">Reason for visit (optional)</label><input id="reason" className="field-input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></div>
        {channel !== 'WALK_IN' && canCheckIn ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checkInNow} onChange={(e) => setCheckInNow(e.target.checked)} /> Patient is here now — check in after booking (today only)</label> : null}
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy || !patient || !doctor || (channel !== 'WALK_IN' && !startAt)}>{busy ? 'Booking…' : channel === 'WALK_IN' ? 'Add to queue' : 'Confirm booking'}</button></div>
      </form>
    </Modal>
  );
}
