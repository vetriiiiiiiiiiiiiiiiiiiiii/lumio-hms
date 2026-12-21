export interface PatientSummary {
  id: string;
  globalPatientId: string;
  fullName: string;
  dateOfBirth: string;
  gender: string | null;
  status: string;
  city: string | null;
  mergedIntoId: string | null;
  phone: string | null;
  email: string | null;
  /** On a shared family account: SELF = the account holder, else how they relate to the holder. */
  familyRelationship?: string | null;
}

export interface Appointment {
  id: string;
  appointmentNumber: string;
  status: string;
  source: string;
  startAt: string;
  endAt: string;
  reason: string | null;
  checkedInAt: string | null;
  cancelReason: string | null;
  rescheduledFromId: string | null;
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  doctor: { staffId: string; fullName: string; specialization: string | null };
  department: { id: string; name: string };
  visit: { id: string; visitNumber: string; tokenNumber: number; status: string } | null;
}

export interface Doctor {
  staffId: string;
  userId: string;
  fullName: string;
  designation: string | null;
  specialization: string;
  qualifications: string | null;
  registrationNumber: string | null;
  consultationFee: string | null;
  isAcceptingAppointments: boolean;
  departments: Array<{ id: string; name: string; code: string }>;
}

export interface Slot {
  startAt: string;
  endAt: string;
  departmentId: string;
  capacity: number;
  available: number;
  status: 'AVAILABLE' | 'FULL' | 'PAST';
}

export interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface DuplicateCandidate {
  patient: PatientSummary;
  score: number;
  reasons: string[];
}
