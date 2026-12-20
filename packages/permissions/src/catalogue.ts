/**
 * Lumio HMS permission catalogue.
 *
 * This file is the single source of truth for permission codes. The database `permissions`
 * table is seeded from it, and both the API guards and client navigation read from it.
 *
 * Scope semantics:
 *  - PLATFORM:     Lumio platform operations. Never grants access to patient data.
 *  - ORGANIZATION: Organization-wide administration (across that organization's hospitals).
 *  - HOSPITAL:     Operations inside one hospital. Always evaluated against a specific hospitalId.
 *  - SELF:         A patient acting on their own records.
 */
export type PermissionScope = 'PLATFORM' | 'ORGANIZATION' | 'HOSPITAL' | 'SELF';

export interface PermissionDefinition {
  code: string;
  scope: PermissionScope;
  description: string;
  /** Sensitive permissions are always audited when exercised. */
  sensitive?: boolean;
}

const def = (
  code: string,
  scope: PermissionScope,
  description: string,
  sensitive = false,
): PermissionDefinition => ({ code, scope, description, sensitive });

export const PERMISSION_DEFINITIONS = [
  // Platform
  def('platform.organizations.manage', 'PLATFORM', 'Create and manage organizations'),
  def('platform.hospitals.manage', 'PLATFORM', 'Create, activate and suspend hospitals', true),
  def('platform.users.manage', 'PLATFORM', 'Manage Lumio platform users', true),
  def('platform.system.read', 'PLATFORM', 'View system health, jobs and usage'),
  def('platform.audit.read', 'PLATFORM', 'Read platform-level audit events', true),
  def('platform.support_access.request', 'PLATFORM', 'Request time-boxed support access to a hospital', true),

  // Organization
  def('organization.hospitals.read', 'ORGANIZATION', 'View hospitals in the organization'),
  def('organization.hospitals.manage', 'ORGANIZATION', 'Create and configure hospitals in the organization', true),
  def('organization.users.manage', 'ORGANIZATION', 'Manage users across the organization', true),

  // Hospital administration
  def('hospital.read', 'HOSPITAL', 'View hospital profile'),
  def('hospital.settings.manage', 'HOSPITAL', 'Configure hospital settings', true),
  def('hospital.support_access.approve', 'HOSPITAL', 'Approve platform support access', true),
  def('department.read', 'HOSPITAL', 'View departments'),
  def('department.manage', 'HOSPITAL', 'Create and edit departments'),
  def('staff.read', 'HOSPITAL', 'View staff directory'),
  def('staff.manage', 'HOSPITAL', 'Onboard staff and assign roles', true),
  def('staff.mfa.reset', 'HOSPITAL', 'Reset a staff member\'s two-factor sign-in (lost phone)', true),
  def('audit.read', 'HOSPITAL', 'Read hospital audit logs', true),
  def('reports.read', 'HOSPITAL', 'View operational and financial reports'),

  // Patients
  def('patient.register', 'HOSPITAL', 'Register new patients'),
  def('patient.search', 'HOSPITAL', 'Search patient demographics'),
  def('patient.read', 'HOSPITAL', 'View patient demographic profile'),
  def('patient.update', 'HOSPITAL', 'Update patient demographics', true),
  def('patient.merge', 'HOSPITAL', 'Approve merging of duplicate patients', true),
  def('patient.clinical.read', 'HOSPITAL', 'Read clinical history of patients under care', true),

  // Appointments & reception
  def('appointment.read', 'HOSPITAL', 'View appointments'),
  def('appointment.create', 'HOSPITAL', 'Book appointments'),
  def('appointment.update', 'HOSPITAL', 'Reschedule appointments'),
  def('appointment.cancel', 'HOSPITAL', 'Cancel appointments'),
  def('appointment.checkin', 'HOSPITAL', 'Check patients in'),
  def('queue.read', 'HOSPITAL', 'View queues'),
  def('queue.manage', 'HOSPITAL', 'Manage queues and tokens'),
  def('schedule.manage', 'HOSPITAL', 'Manage doctor schedules'),

  // Clinical
  def('consultation.read', 'HOSPITAL', 'View consultations', true),
  def('consultation.write', 'HOSPITAL', 'Record consultations, notes, vitals and diagnoses', true),
  def('investigation.order', 'HOSPITAL', 'Order laboratory and radiology investigations'),
  def('prescription.create', 'HOSPITAL', 'Draft prescriptions'),
  def('prescription.finalize', 'HOSPITAL', 'Finalize prescriptions (authorized clinicians only)', true),
  def('report.review', 'HOSPITAL', 'Review verified diagnostic reports', true),

  // Laboratory
  def('lab.order.read', 'HOSPITAL', 'View laboratory orders'),
  def('lab.sample.manage', 'HOSPITAL', 'Collect and process samples'),
  def('lab.result.enter', 'HOSPITAL', 'Enter laboratory results'),
  def('lab.result.verify', 'HOSPITAL', 'Verify laboratory results', true),
  def('lab.report.release', 'HOSPITAL', 'Release verified laboratory reports', true),
  def('lab.catalogue.manage', 'HOSPITAL', 'Manage laboratory catalogue and pricing'),

  // Radiology
  def('radiology.order.read', 'HOSPITAL', 'View radiology orders'),
  def('radiology.schedule.manage', 'HOSPITAL', 'Schedule imaging'),
  def('radiology.report.write', 'HOSPITAL', 'Draft radiology reports'),
  def('radiology.report.verify', 'HOSPITAL', 'Verify and release radiology reports', true),
  def('radiology.catalogue.manage', 'HOSPITAL', 'Manage radiology services and pricing'),

  // Pharmacy & inventory
  def('pharmacy.prescription.read', 'HOSPITAL', 'View prescriptions sent to pharmacy'),
  def('pharmacy.dispense', 'HOSPITAL', 'Dispense medicines', true),
  def('pharmacy.token.manage', 'HOSPITAL', 'Manage pharmacy tokens'),
  def('inventory.read', 'HOSPITAL', 'View stock'),
  def('inventory.manage', 'HOSPITAL', 'Receive stock, adjust and manage purchase orders', true),
  def('inventory.transfer.approve', 'HOSPITAL', 'Approve inter-warehouse stock transfers', true),

  // Billing
  def('billing.invoice.read', 'HOSPITAL', 'View invoices'),
  def('billing.invoice.create', 'HOSPITAL', 'Create invoices'),
  def('billing.payment.receive', 'HOSPITAL', 'Receive payments', true),
  def('billing.discount.approve', 'HOSPITAL', 'Approve discounts', true),
  def('billing.refund.process', 'HOSPITAL', 'Process refunds', true),
  def('billing.reconcile', 'HOSPITAL', 'Cashier sessions and reconciliation', true),

  // IPD & nursing
  def('admission.read', 'HOSPITAL', 'View admissions'),
  def('admission.manage', 'HOSPITAL', 'Admit, transfer and discharge patients', true),
  def('admission.discharge.approve', 'HOSPITAL', 'Approve discharge and sign discharge summaries', true),
  def('bed.manage', 'HOSPITAL', 'Manage wards and beds'),
  def('nursing.assign', 'HOSPITAL', 'Assign nurses to inpatients'),
  def('nursing.observation.write', 'HOSPITAL', 'Record nursing observations and notes', true),
  def('nursing.medication.administer', 'HOSPITAL', 'Record medication administration', true),

  // Communication & AI voice
  def('notification.manage', 'HOSPITAL', 'Manage notification templates and preferences'),
  def('voice_agent.manage', 'HOSPITAL', 'Configure the AI receptionist'),
  def('voice_agent.calls.read', 'HOSPITAL', 'View AI call history and analytics', true),

  // Patient self-service
  def('self.profile.manage', 'SELF', 'Manage own profile and consents'),
  def('self.records.read', 'SELF', 'Read own released records'),
  def('self.billing.read', 'SELF', 'Read own bills, payments and refunds'),
  def('self.billing.pay', 'SELF', 'Pay own bills online'),
  def('self.appointments.manage', 'SELF', 'Book and manage own appointments'),
] as const satisfies readonly PermissionDefinition[];

export type PermissionCode = (typeof PERMISSION_DEFINITIONS)[number]['code'];

export const PERMISSIONS: ReadonlyMap<string, PermissionDefinition> = new Map(
  PERMISSION_DEFINITIONS.map((p) => [p.code, p]),
);

export function isPermissionCode(code: string): code is PermissionCode {
  return PERMISSIONS.has(code);
}
