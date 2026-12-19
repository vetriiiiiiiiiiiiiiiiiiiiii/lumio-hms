export const TZ = 'Asia/Kolkata';

export interface PublicDoctor {
  staffId: string;
  fullName: string;
  specialization: string;
  qualifications: string | null;
  bio: string | null;
  consultationFee: string | null;
  departments: Array<{ id: string; name: string }>;
}

export interface PublicSlot {
  startAt: string;
  endAt: string;
  departmentId: string;
  available: number;
  status: 'AVAILABLE' | 'FULL' | 'PAST';
}

export interface MyAppointment {
  id: string;
  appointmentNumber: string;
  status: string;
  source: string;
  startAt: string;
  endAt: string;
  reason: string | null;
  cancelReason: string | null;
  doctor: { staffId: string; fullName: string; specialization: string | null };
  department: { id: string; name: string };
  hospital: { id: string; name: string };
  visit: { visitNumber: string; tokenNumber: number } | null;
}

export const fmtTime = (iso: string) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
export const fmtLongDate = (iso: string) => new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(iso));
export const localDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const addDay = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

export const STATUS_LABEL: Record<string, string> = {
  CONFIRMED: 'Confirmed',
  PENDING: 'Pending',
  CHECKED_IN: 'Checked in',
  IN_CONSULTATION: 'With the doctor',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  NO_SHOW: 'Missed',
  RESCHEDULED: 'Moved',
};
