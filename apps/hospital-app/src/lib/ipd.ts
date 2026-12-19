export interface WardRow { id: string; code: string; name: string; type: string; floor: string | null; dailyRate: number; isActive: boolean; beds: number; available: number; occupied: number; cleaning: number; maintenance: number }
export interface BedTile { id: string; code: string; status: 'AVAILABLE' | 'OCCUPIED' | 'CLEANING' | 'MAINTENANCE'; isActive: boolean; ward: { id: string; code: string; name: string; type: string; dailyRate: number }; occupant: { admissionId: string; admissionNumber: string; status: string; patient: { fullName: string; globalPatientId: string; gender: string | null; dateOfBirth: string }; attendingDoctor: string; since: string } | null }
export interface Admission {
  id: string; admissionNumber: string; status: 'REQUESTED' | 'ADMITTED' | 'DISCHARGE_APPROVED' | 'DISCHARGED' | 'CANCELLED';
  patient: { id: string; globalPatientId: string; fullName: string; dateOfBirth: string; gender: string | null };
  department: { id: string; name: string }; attendingDoctor: { staffId: string; fullName: string };
  reason: string; provisionalDiagnosis: string | null; visit: { id: string; visitNumber: string } | null;
  requestedBy: string; requestedAt: string; admittedAt: string | null; dischargeApprovedAt: string | null; dischargedAt: string | null; cancelReason: string | null;
  bed: { bedId: string; code: string; ward: { id: string; name: string }; since: string; dailyRate: number } | null;
  bedHistory: Array<{ id: string; bed: string; ward: string; startAt: string; endAt: string | null; dailyRate: number; reason: string | null; by: string }>;
  nurses: Array<{ assignmentId: string; staffId: string; fullName: string; since: string }>;
  dischargeSummary: { status: 'DRAFT' | 'FINAL'; finalizedAt: string | null; releasedToPatient: boolean } | null;
  billing?: { invoices: Array<{ invoiceNumber: string; status: string; balance: number }>; note: string | null };
}
export interface Observation { id: string; recordedAt: string; by: string; temperatureC: number | null; pulse: number | null; respiratoryRate: number | null; systolic: number | null; diastolic: number | null; spo2: number | null; painScore: number | null; consciousness: string | null; intakeMl: number | null; outputMl: number | null; note: string | null }
export interface MedOrder { id: string; medicineName: string; strength: string | null; dose: string; route: string; frequency: string; scheduleTimes: string[]; asNeeded: boolean; instructions: string | null; orderedBy: string; startAt: string; stoppedAt: string | null; stopReason: string | null }
export interface Chart {
  access: 'care' | 'break_glass';
  observations: Observation[];
  notes: Array<{ id: string; kind: 'NOTE' | 'HANDOVER'; text: string; by: string; at: string }>;
  medicationOrders: MedOrder[];
  dischargeSummary: { status: 'DRAFT' | 'FINAL'; finalDiagnosis: string; courseInHospital: string; conditionAtDischarge: string; dischargeMedications: string | null; followUpInstructions: string | null; releasedToPatient: boolean; author: string; finalizedBy: string | null; finalizedAt: string | null } | null;
}
export interface Mar { date: string; timezone: string; orders: Array<{ orderId: string; medicine: string; dose: string; route: string; frequency: string; asNeeded: boolean; instructions: string | null; stoppedAt: string | null; doses: Array<{ scheduledFor: string; status: 'DUE' | 'OVERDUE' | 'ADMINISTERED' | 'WITHHELD' | 'MISSED'; administeredAt: string | null; reason: string | null; recordedBy: string | null }>; asNeededDoses: Array<{ administeredAt: string | null; recordedBy: string }> }> }

export const BED_STYLE: Record<string, string> = { AVAILABLE: 'border-success/40 bg-success/5', OCCUPIED: 'border-primary/40 bg-primary-subtle', CLEANING: 'border-warning/40 bg-warning/10', MAINTENANCE: 'border-line bg-canvas opacity-70' };
export const ADM_STYLE: Record<string, string> = { REQUESTED: 'bg-warning/10 text-warning', ADMITTED: 'bg-primary-subtle text-primary', DISCHARGE_APPROVED: 'bg-navy/10 text-navy', DISCHARGED: 'bg-success/10 text-success', CANCELLED: 'bg-canvas text-muted' };
export const DOSE_STYLE: Record<string, string> = { DUE: 'bg-canvas text-ink', OVERDUE: 'bg-critical/10 text-critical', ADMINISTERED: 'bg-success/10 text-success', WITHHELD: 'bg-warning/10 text-warning', MISSED: 'bg-critical/10 text-critical' };
