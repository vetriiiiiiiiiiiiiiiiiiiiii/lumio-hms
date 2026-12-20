import type { PermissionCode } from './catalogue';

export type RoleScope = 'PLATFORM' | 'ORGANIZATION' | 'HOSPITAL' | 'PATIENT';

export interface SystemRoleDefinition {
  code: string;
  name: string;
  scope: RoleScope;
  description: string;
  /** Holders must enrol MFA before using any non-MFA endpoint. */
  requiresMfa: boolean;
  permissions: readonly PermissionCode[];
}

const HOSPITAL_ADMIN_CORE = [
  'hospital.read',
  'hospital.settings.manage',
  'hospital.support_access.approve',
  'department.read',
  'department.manage',
  'staff.read',
  'staff.manage',
  'staff.mfa.reset',
  'audit.read',
  'reports.read',
  'schedule.manage',
  'lab.catalogue.manage',
  'radiology.catalogue.manage',
  'bed.manage',
  'nursing.assign',
  'notification.manage',
  'voice_agent.manage',
  'voice_agent.calls.read',
] as const satisfies readonly PermissionCode[];

const RECEPTION_CORE = [
  'hospital.read',
  'department.read',
  'patient.register',
  'patient.search',
  'patient.read',
  'appointment.read',
  'appointment.create',
  'appointment.update',
  'appointment.cancel',
  'appointment.checkin',
  'queue.read',
  'queue.manage',
] as const satisfies readonly PermissionCode[];

/**
 * Built-in roles. Hospitals may later define custom roles (stored in the DB with
 * `isSystem = false`). Permissions here are seeded and kept in sync on every deploy.
 */
export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    code: 'LUMIO_SUPER_ADMIN',
    name: 'Lumio Super Admin',
    scope: 'PLATFORM',
    description: 'Lumio platform operations. Holds no clinical or patient-data permissions.',
    requiresMfa: true,
    permissions: [
      'platform.organizations.manage',
      'platform.hospitals.manage',
      'platform.users.manage',
      'platform.system.read',
      'platform.audit.read',
      'platform.support_access.request',
    ],
  },
  {
    code: 'ORGANIZATION_ADMIN',
    name: 'Organization Admin',
    scope: 'ORGANIZATION',
    description: 'Administers all hospitals of one organization. No clinical permissions.',
    requiresMfa: true,
    permissions: [
      'organization.hospitals.read',
      'organization.hospitals.manage',
      'organization.users.manage',
      ...HOSPITAL_ADMIN_CORE,
    ],
  },
  {
    code: 'HOSPITAL_ADMIN',
    name: 'Hospital Admin',
    scope: 'HOSPITAL',
    description: 'Manages staff, configuration and reports of one hospital.',
    requiresMfa: true,
    permissions: [...HOSPITAL_ADMIN_CORE, 'patient.search', 'patient.read', 'patient.merge', 'appointment.read', 'queue.read', 'billing.invoice.read', 'billing.discount.approve', 'inventory.read', 'admission.read'],
  },
  {
    code: 'RECEPTIONIST',
    name: 'Receptionist',
    scope: 'HOSPITAL',
    description: 'Front desk: registration, appointments, check-in and queues.',
    requiresMfa: false,
    permissions: [...RECEPTION_CORE, 'patient.update', 'billing.invoice.read', 'admission.read', 'admission.manage'],
  },
  {
    code: 'DOCTOR',
    name: 'Doctor',
    scope: 'HOSPITAL',
    description: 'Consults assigned patients, orders investigations and prescribes.',
    requiresMfa: false,
    permissions: [
      'hospital.read',
      'department.read',
      'patient.search',
      'patient.read',
      'patient.clinical.read',
      'appointment.read',
      'queue.read',
      'consultation.read',
      'consultation.write',
      'investigation.order',
      'prescription.create',
      'prescription.finalize',
      'report.review',
      'lab.order.read',
      'radiology.order.read',
      'admission.read',
      'admission.manage',
      'admission.discharge.approve',
    ],
  },
  {
    code: 'LAB_TECHNICIAN',
    name: 'Laboratory Staff',
    scope: 'HOSPITAL',
    description: 'Collects samples, processes them and enters results.',
    requiresMfa: false,
    permissions: ['hospital.read', 'patient.read', 'lab.order.read', 'lab.sample.manage', 'lab.result.enter', 'queue.read'],
  },
  {
    code: 'LAB_VERIFIER',
    name: 'Authorized Laboratory Verifier',
    scope: 'HOSPITAL',
    description: 'Reviews, verifies and releases laboratory reports.',
    requiresMfa: false,
    permissions: ['hospital.read', 'patient.read', 'lab.order.read', 'lab.result.verify', 'lab.report.release'],
  },
  {
    code: 'RADIOLOGY_STAFF',
    name: 'Radiology Staff',
    scope: 'HOSPITAL',
    description: 'Schedules and performs imaging.',
    requiresMfa: false,
    permissions: ['hospital.read', 'patient.read', 'radiology.order.read', 'radiology.schedule.manage', 'queue.read'],
  },
  {
    code: 'RADIOLOGIST',
    name: 'Radiologist',
    scope: 'HOSPITAL',
    description: 'Reports and verifies imaging studies.',
    requiresMfa: false,
    permissions: ['hospital.read', 'patient.read', 'patient.clinical.read', 'radiology.order.read', 'radiology.report.write', 'radiology.report.verify'],
  },
  {
    code: 'BILLING_STAFF',
    name: 'Billing Staff',
    scope: 'HOSPITAL',
    description: 'Invoices, payments, refunds and reconciliation.',
    requiresMfa: false,
    permissions: [
      'hospital.read',
      'patient.search',
      'patient.read',
      'billing.invoice.read',
      'billing.invoice.create',
      'billing.payment.receive',
      'billing.refund.process',
      'billing.reconcile',
    ],
  },
  {
    code: 'PHARMACIST',
    name: 'Pharmacist',
    scope: 'HOSPITAL',
    description: 'Processes prescriptions and dispenses medicines.',
    requiresMfa: false,
    permissions: ['hospital.read', 'patient.read', 'pharmacy.prescription.read', 'pharmacy.dispense', 'pharmacy.token.manage', 'inventory.read'],
  },
  {
    code: 'INVENTORY_MANAGER',
    name: 'Inventory Manager',
    scope: 'HOSPITAL',
    description: 'Manages stock, purchase orders and transfers.',
    requiresMfa: false,
    permissions: ['hospital.read', 'inventory.read', 'inventory.manage', 'inventory.transfer.approve'],
  },
  {
    code: 'NURSE',
    name: 'Nurse',
    scope: 'HOSPITAL',
    description: 'Cares for assigned inpatients.',
    requiresMfa: false,
    permissions: [
      'hospital.read',
      'patient.read',
      'patient.clinical.read',
      'admission.read',
      'consultation.read',
      'nursing.observation.write',
      'nursing.medication.administer',
      'nursing.assign',
      'queue.read',
    ],
  },
  {
    code: 'PATIENT',
    name: 'Patient',
    scope: 'PATIENT',
    description: 'Patient portal user. Accesses only their own released records.',
    requiresMfa: false,
    permissions: ['self.profile.manage', 'self.records.read', 'self.appointments.manage', 'self.billing.read', 'self.billing.pay'],
  },
];

export const SYSTEM_ROLE_BY_CODE: ReadonlyMap<string, SystemRoleDefinition> = new Map(
  SYSTEM_ROLES.map((r) => [r.code, r]),
);
