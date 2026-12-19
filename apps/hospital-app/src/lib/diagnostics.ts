export type Priority = 'ROUTINE' | 'URGENT' | 'STAT';
export type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL';

export interface LabTest {
  id: string;
  code: string;
  name: string;
  category: string;
  specimenType: string;
  price: number;
  turnaroundHours: number;
  instructions: string | null;
  isActive: boolean;
  parameters: Array<{
    id: string;
    code: string;
    name: string;
    unit: string | null;
    valueType: 'NUMERIC' | 'TEXT' | 'OPTION';
    options: string[];
    normalOptions: string[];
    decimals: number;
    isActive: boolean;
    ranges: Array<{ sex: string | null; ageMinYears: number | null; ageMaxYears: number | null; low: number | null; high: number | null; criticalLow: number | null; criticalHigh: number | null; text: string | null }>;
  }>;
}

export interface LabPackage { id: string; code: string; name: string; price: number; listPrice: number; isActive: boolean; tests: Array<{ id: string; code: string; name: string }> }

export interface RadService { id: string; code: string; name: string; modality: string; bodyPart: string | null; price: number; durationMinutes: number; preparationInstructions: string | null; isActive: boolean }

export interface LabResult { id: string; parameterId: string; name: string; value: string; unit: string | null; referenceText: string | null; flag: Flag; comment: string | null; enteredBy: string; enteredAt: string; locked: boolean }

export interface LabItem {
  id: string;
  testId: string;
  testName: string;
  specimenType: string;
  package: { id: string; code: string; name: string } | null;
  status: string;
  sampleId: string | null;
  price: number;
  resultVersion: number;
  shownVersion: number | null;
  releasedVersion: number | null;
  correctionInProgress: boolean;
  correctionReason: string | null;
  verifiedAt: string | null;
  releasedAt: string | null;
  cancelReason: string | null;
  results: LabResult[];
  verifications: Array<{ version: number; approved: boolean; comment: string | null; by: string; at: string }>;
  parameters?: Array<{ id: string; code: string; name: string; unit: string | null; valueType: 'NUMERIC' | 'TEXT' | 'OPTION'; options: string[]; decimals: number; referenceText: string | null }>;
}

export interface LabOrder {
  id: string;
  orderNumber: string;
  reportNumber: string | null;
  priority: Priority;
  clinicalNotes: string | null;
  status: 'ORDERED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  createdAt: string;
  orderedBy: { staffId: string; fullName: string };
  reviewed: { at: string; by: string | null } | null;
  visit: { id: string; visitNumber: string } | null;
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  samples: Array<{ id: string; sampleNumber: string; specimenType: string; status: string; collectedAt: string; collectedBy: string; receivedAt: string | null; rejectionReason: string | null }>;
  items: LabItem[];
}

export interface RadOrder {
  id: string;
  orderNumber: string;
  reportNumber: string | null;
  status: string;
  priority: Priority;
  priorityReason: string | null;
  clinicalIndication: string | null;
  service: { id: string; code: string; name: string; modality: string; bodyPart: string | null; preparationInstructions: string | null };
  durationMinutes: number;
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  orderedBy: { staffId: string; fullName: string };
  technician: { staffId: string; fullName: string } | null;
  radiologist: { staffId: string; fullName: string } | null;
  scheduledAt: string | null;
  scheduleOverrideReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  verifiedAt: string | null;
  reportVersion: number;
  releasedVersion: number | null;
  correctionInProgress: boolean;
  reviewed: { at: string; by: string | null } | null;
  cancelReason: string | null;
  createdAt: string;
  reports: Array<{ id: string; version: number; status: string; findings: string | null; impression: string | null; correctionReason: string | null; author: string; submittedAt: string | null; verifiedBy: string | null; verifiedAt: string | null }>;
  attachments: Array<{ id: string; fileName: string; contentType: string; sizeBytes: number; uploadedBy: string; createdAt: string }>;
}

export const FLAG_STYLE: Record<Flag, string> = {
  NORMAL: '',
  LOW: 'font-semibold text-warning',
  HIGH: 'font-semibold text-warning',
  ABNORMAL: 'font-semibold text-warning',
  CRITICAL_LOW: 'font-bold text-critical',
  CRITICAL_HIGH: 'font-bold text-critical',
};
export const FLAG_MARK: Record<Flag, string> = { NORMAL: '', LOW: 'L', HIGH: 'H', ABNORMAL: '*', CRITICAL_LOW: 'LL', CRITICAL_HIGH: 'HH' };
export const PRIORITY_BADGE: Record<Priority, string> = { STAT: 'bg-critical/10 text-critical', URGENT: 'bg-warning/15 text-ink', ROUTINE: 'bg-canvas text-muted' };
export const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
