import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { Slot } from '../../lib/types';
import { addDay, ErrorBox, fmtTime, localDay } from '../../components/ui';
import type { Hospital } from '../Workspace';

/** Date strip + live slot grid for one doctor. Availability comes from the booking engine. */
export function SlotPicker({ hospital, doctorStaffId, value, onChange }: { hospital: Hospital; doctorStaffId: string; value: string | null; onChange: (startAt: string | null) => void }) {
  const today = localDay();
  const [date, setDate] = useState(today);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [accepting, setAccepting] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setSlots(null);
    setError(null);
    onChangeRef.current(null);
    api<{ slots: Slot[]; acceptingAppointments: boolean }>(`/hospitals/${hospital.hospitalId}/doctors/${doctorStaffId}/slots?date=${date}`)
      .then((r) => {
        setSlots(r.slots);
        setAccepting(r.acceptingAppointments);
      })
      .catch(setError);
  }, [hospital.hospitalId, doctorStaffId, date]);

  const days = Array.from({ length: 14 }, (_, i) => addDay(today, i));
  const open = slots?.filter((s) => s.status === 'AVAILABLE') ?? [];
  return (
    <div>
      <div className="mb-3 flex gap-1 overflow-x-auto pb-1" role="listbox" aria-label="Date">
        {days.map((d) => {
          const dt = new Date(`${d}T12:00:00Z`);
          return (
            <button key={d} type="button" onClick={() => setDate(d)} aria-selected={d === date}
              className={`min-w-14 rounded-md border px-2 py-1.5 text-center text-xs ${d === date ? 'border-primary bg-primary-subtle text-primary' : 'border-line hover:bg-canvas'}`}>
              <span className="block">{d === today ? 'Today' : dt.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</span>
              <span className="block font-semibold">{dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
            </button>
          );
        })}
        <input type="date" className="field-input h-auto w-36 text-xs" value={date} min={today} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Pick another date" />
      </div>
      <ErrorBox error={error} />
      {slots === null ? <div className="h-24 animate-pulse rounded-md bg-canvas" /> : !accepting ? (
        <p className="text-sm text-muted">This doctor is not taking appointments right now.</p>
      ) : slots.length === 0 ? (
        <p className="text-sm text-muted">No OPD session on this day.</p>
      ) : open.length === 0 ? (
        <p className="text-sm text-muted">All {slots.length} slots on this day are booked or past.</p>
      ) : (
        <div className="grid max-h-56 grid-cols-4 gap-1.5 overflow-y-auto sm:grid-cols-6">
          {slots.filter((s) => s.status !== 'PAST').map((s) => (
            <button key={s.startAt} type="button" disabled={s.status !== 'AVAILABLE'} onClick={() => onChange(s.startAt)}
              className={`rounded-md border px-1 py-1.5 text-xs ${value === s.startAt ? 'border-primary bg-primary text-white' : s.status === 'AVAILABLE' ? 'border-line hover:border-primary' : 'cursor-not-allowed border-line bg-canvas text-muted line-through'}`}>
              {fmtTime(s.startAt)}{s.capacity > 1 && s.status === 'AVAILABLE' ? <span className="block text-[10px] opacity-75">{s.available} left</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
