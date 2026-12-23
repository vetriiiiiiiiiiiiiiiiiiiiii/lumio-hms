import type { HealthProfile } from '@lumio/ui/health-questions';
export interface Vital {
  id: string;
  visitId: string | null;
  recordedAt: string;
  recordedBy: string | null;
  temperatureC: number | null;
  pulseBpm: number | null;
  respiratoryRate: number | null;
  systolicMmHg: number | null;
  diastolicMmHg: number | null;
  spo2Percent: number | null;
  weightKg: number | null;
  heightCm: number | null;
  bmi: number | null;
  bloodGlucoseMgDl: number | null;
  painScore: number | null;
  notes: string | null;
  enteredInError: boolean;
  errorReason: string | null;
}

export interface Diagnosis { id: string; description: string; icdCode: string | null; type: string; isPrimary: boolean; status: string; statusReason: string | null }

export interface RxItem {
  id?: string;
  medicineId?: string | null;
  medicineName: string;
  strength: string | null;
  form: string | null;
  dose: string;
  route: string;
  frequency: string;
  durationDays: number | null;
  quantity: number | null;
  timing: string;
  instructions: string | null;
}

export interface Prescription {
  id: string;
  prescriptionNumber: string;
  status: 'DRAFT' | 'FINALIZED' | 'SUPERSEDED' | 'CANCELLED';
  version: number;
  supersedesId: string | null;
  notes: string | null;
  finalizedAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  prescriber: { staffId: string; fullName: string; specialization: string | null; qualifications: string | null; registrationNumber: string | null; registrationCouncil: string | null };
  items: RxItem[];
}

export interface Consultation {
  id: string;
  status: 'DRAFT' | 'FINALIZED';
  version: number;
  chiefComplaint: string | null;
  historyOfPresentIllness: string | null;
  pastHistory: string | null;
  examinationFindings: string | null;
  assessment: string | null;
  plan: string | null;
  followUpInstructions: string | null;
  releasedToPatient: boolean;
  finalizedAt: string | null;
  updatedAt: string;
}

export interface Workspace {
  visit: {
    id: string;
    visitNumber: string;
    tokenNumber: number;
    status: string;
    checkedInAt: string;
    department: { id: string; name: string };
    doctor: { staffId: string; fullName: string };
    appointment: { id: string; appointmentNumber: string; status: string; startAt: string; reason: string | null; source: string } | null;
  };
  patient: {
    id: string;
    globalPatientId: string;
    fullName: string;
    dateOfBirth: string;
    gender: string | null;
    allergies: Array<{ id: string; allergen: string; category: string; reaction: string | null; severity: string }>;
    conditions: Array<{ id: string; description: string; since: string | null }>;
    /** The patient's own answers at registration; null when never asked. */
    healthProfile: HealthProfile | null;
  };
  consultation: Consultation | null;
  diagnoses: Diagnosis[];
  vitals: Vital[];
  notes: Array<{ id: string; text: string; addendumToId: string | null; author: string; createdAt: string }>;
  prescriptions: Prescription[];
  followUp: { id: string; recommendedDate: string; notes: string | null; status: string; appointment: { appointmentNumber: string; startAt: string } | null } | null;
  referrals: Array<{ id: string; status: string; urgency: string; reason: string; to: string | null; createdAt: string }>;
  permissions: { canWrite: boolean; canPrescribe: boolean; canFinalizePrescription: boolean; canRecordVitals: boolean };
}

export interface TimelineEvent {
  id: string;
  kind: string;
  event: string;
  at: string;
  hospital: { id: string; name: string };
  title: string;
  detail: string | null;
  ref: { type: string; id: string };
}

export const TIMINGS: Array<[string, string]> = [
  ['ANY', 'Any time'],
  ['AFTER_FOOD', 'After food'],
  ['BEFORE_FOOD', 'Before food'],
  ['WITH_FOOD', 'With food'],
  ['EMPTY_STOMACH', 'Empty stomach'],
  ['BEDTIME', 'At bedtime'],
];
export const timingLabel = (t: string) => TIMINGS.find(([k]) => k === t)?.[1] ?? t;
