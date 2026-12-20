# Lumio HMS — RBAC Matrix

> Generated from `packages/permissions` (the source of truth) by `scripts/generate-rbac-matrix.cjs`.
> Do not edit the tables by hand.

## Roles

| Abbr | Role | Scope | MFA required | Description |
|---|---|---|---|---|
| SA | Lumio Super Admin (`LUMIO_SUPER_ADMIN`) | PLATFORM | Yes | Lumio platform operations. Holds no clinical or patient-data permissions. |
| OA | Organization Admin (`ORGANIZATION_ADMIN`) | ORGANIZATION | Yes | Administers all hospitals of one organization. No clinical permissions. |
| HA | Hospital Admin (`HOSPITAL_ADMIN`) | HOSPITAL | Yes | Manages staff, configuration and reports of one hospital. |
| REC | Receptionist (`RECEPTIONIST`) | HOSPITAL | No | Front desk: registration, appointments, check-in and queues. |
| DOC | Doctor (`DOCTOR`) | HOSPITAL | No | Consults assigned patients, orders investigations and prescribes. |
| LAB | Laboratory Staff (`LAB_TECHNICIAN`) | HOSPITAL | No | Collects samples, processes them and enters results. |
| LBV | Authorized Laboratory Verifier (`LAB_VERIFIER`) | HOSPITAL | No | Reviews, verifies and releases laboratory reports. |
| RAD | Radiology Staff (`RADIOLOGY_STAFF`) | HOSPITAL | No | Schedules and performs imaging. |
| RDG | Radiologist (`RADIOLOGIST`) | HOSPITAL | No | Reports and verifies imaging studies. |
| BIL | Billing Staff (`BILLING_STAFF`) | HOSPITAL | No | Invoices, payments, refunds and reconciliation. |
| PHA | Pharmacist (`PHARMACIST`) | HOSPITAL | No | Processes prescriptions and dispenses medicines. |
| INV | Inventory Manager (`INVENTORY_MANAGER`) | HOSPITAL | No | Manages stock, purchase orders and transfers. |
| NUR | Nurse (`NURSE`) | HOSPITAL | No | Cares for assigned inpatients. |
| PAT | Patient (`PATIENT`) | PATIENT | No | Patient portal user. Accesses only their own released records. |

## Permission matrix

| Permission | Scope | Sensitive | SA | OA | HA | REC | DOC | LAB | LBV | RAD | RDG | BIL | PHA | INV | NUR | PAT |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `platform.organizations.manage` — Create and manage organizations | PLATFORM |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `platform.hospitals.manage` — Create, activate and suspend hospitals | PLATFORM | ● | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `platform.users.manage` — Manage Lumio platform users | PLATFORM | ● | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `platform.system.read` — View system health, jobs and usage | PLATFORM |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `platform.audit.read` — Read platform-level audit events | PLATFORM | ● | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `platform.support_access.request` — Request time-boxed support access to a hospital | PLATFORM | ● | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |  |
| `organization.hospitals.read` — View hospitals in the organization | ORGANIZATION |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |
| `organization.hospitals.manage` — Create and configure hospitals in the organization | ORGANIZATION | ● |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |
| `organization.users.manage` — Manage users across the organization | ORGANIZATION | ● |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |  |
| `hospital.read` — View hospital profile | HOSPITAL |  |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `hospital.settings.manage` — Configure hospital settings | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `hospital.support_access.approve` — Approve platform support access | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `department.read` — View departments | HOSPITAL |  |  | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |  |
| `department.manage` — Create and edit departments | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `staff.read` — View staff directory | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `staff.manage` — Onboard staff and assign roles | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `staff.mfa.reset` — Reset a staff member's two-factor sign-in (lost phone) | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `audit.read` — Read hospital audit logs | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `reports.read` — View operational and financial reports | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `patient.register` — Register new patients | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `patient.search` — Search patient demographics | HOSPITAL |  |  |  | ✓ | ✓ | ✓ |  |  |  |  | ✓ |  |  |  |  |
| `patient.read` — View patient demographic profile | HOSPITAL |  |  |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  |
| `patient.update` — Update patient demographics | HOSPITAL | ● |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `patient.merge` — Approve merging of duplicate patients | HOSPITAL | ● |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `patient.clinical.read` — Read clinical history of patients under care | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  | ✓ |  |  |  | ✓ |  |
| `appointment.read` — View appointments | HOSPITAL |  |  |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |  |
| `appointment.create` — Book appointments | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `appointment.update` — Reschedule appointments | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `appointment.cancel` — Cancel appointments | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `appointment.checkin` — Check patients in | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `queue.read` — View queues | HOSPITAL |  |  |  | ✓ | ✓ | ✓ | ✓ |  | ✓ |  |  |  |  | ✓ |  |
| `queue.manage` — Manage queues and tokens | HOSPITAL |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| `schedule.manage` — Manage doctor schedules | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `consultation.read` — View consultations | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  |  |  |  |  | ✓ |  |
| `consultation.write` — Record consultations, notes, vitals and diagnoses | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `investigation.order` — Order laboratory and radiology investigations | HOSPITAL |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `prescription.create` — Draft prescriptions | HOSPITAL |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `prescription.finalize` — Finalize prescriptions (authorized clinicians only) | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `report.review` — Review verified diagnostic reports | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `lab.order.read` — View laboratory orders | HOSPITAL |  |  |  |  |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |
| `lab.sample.manage` — Collect and process samples | HOSPITAL |  |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| `lab.result.enter` — Enter laboratory results | HOSPITAL |  |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| `lab.result.verify` — Verify laboratory results | HOSPITAL | ● |  |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |
| `lab.report.release` — Release verified laboratory reports | HOSPITAL | ● |  |  |  |  |  |  | ✓ |  |  |  |  |  |  |  |
| `lab.catalogue.manage` — Manage laboratory catalogue and pricing | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `radiology.order.read` — View radiology orders | HOSPITAL |  |  |  |  |  | ✓ |  |  | ✓ | ✓ |  |  |  |  |  |
| `radiology.schedule.manage` — Schedule imaging | HOSPITAL |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |  |  |
| `radiology.report.write` — Draft radiology reports | HOSPITAL |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |  |
| `radiology.report.verify` — Verify and release radiology reports | HOSPITAL | ● |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |  |
| `radiology.catalogue.manage` — Manage radiology services and pricing | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `pharmacy.prescription.read` — View prescriptions sent to pharmacy | HOSPITAL |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |
| `pharmacy.dispense` — Dispense medicines | HOSPITAL | ● |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |
| `pharmacy.token.manage` — Manage pharmacy tokens | HOSPITAL |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |
| `inventory.read` — View stock | HOSPITAL |  |  |  | ✓ |  |  |  |  |  |  |  | ✓ | ✓ |  |  |
| `inventory.manage` — Receive stock, adjust and manage purchase orders | HOSPITAL | ● |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |
| `inventory.transfer.approve` — Approve inter-warehouse stock transfers | HOSPITAL | ● |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |
| `billing.invoice.read` — View invoices | HOSPITAL |  |  |  | ✓ | ✓ |  |  |  |  |  | ✓ |  |  |  |  |
| `billing.invoice.create` — Create invoices | HOSPITAL |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |
| `billing.payment.receive` — Receive payments | HOSPITAL | ● |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |
| `billing.discount.approve` — Approve discounts | HOSPITAL | ● |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `billing.refund.process` — Process refunds | HOSPITAL | ● |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |
| `billing.reconcile` — Cashier sessions and reconciliation | HOSPITAL | ● |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |  |
| `admission.read` — View admissions | HOSPITAL |  |  |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  | ✓ |  |
| `admission.manage` — Admit, transfer and discharge patients | HOSPITAL | ● |  |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |
| `admission.discharge.approve` — Approve discharge and sign discharge summaries | HOSPITAL | ● |  |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |
| `bed.manage` — Manage wards and beds | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `nursing.assign` — Assign nurses to inpatients | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  | ✓ |  |
| `nursing.observation.write` — Record nursing observations and notes | HOSPITAL | ● |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |
| `nursing.medication.administer` — Record medication administration | HOSPITAL | ● |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |
| `notification.manage` — Manage notification templates and preferences | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `voice_agent.manage` — Configure the AI receptionist | HOSPITAL |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `voice_agent.calls.read` — View AI call history and analytics | HOSPITAL | ● |  | ✓ | ✓ |  |  |  |  |  |  |  |  |  |  |  |
| `self.profile.manage` — Manage own profile and consents | SELF |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |
| `self.records.read` — Read own released records | SELF |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |
| `self.billing.read` — Read own bills, payments and refunds | SELF |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |
| `self.billing.pay` — Pay own bills online | SELF |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |
| `self.appointments.manage` — Book and manage own appointments | SELF |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |

## Resolution rules (enforced in `resolveHospitalPermissions` and the API guards)

1. Hospital-scoped role assignments apply **only** in the hospital they were granted in, and only
   while the user's membership (`UserHospitalAccess`) of that hospital is ACTIVE.
2. Organization-scoped assignments apply to every hospital of that organization.
3. Platform roles contribute **only** platform permissions. They never grant hospital access.
4. Support access: an APPROVED, unexpired `SupportAccessGrant` contributes exactly its listed
   hospital permissions. Approval workflow: Phase 8.
5. Patient roles contribute only SELF permissions, which apply to the patient's own records.
6. A suspended or inactive hospital rejects all hospital-scoped requests.
7. Privileged roles (MFA required) cannot use anything except MFA enrolment until MFA is enabled.

## Role assignment rules (`canAssignHospitalRole`)
* The assigner needs `staff.manage` in that hospital.
* Only HOSPITAL-scope roles can be granted from a hospital context.
* Nobody can change their own roles.
* A role carrying administrative permissions (`staff.manage`, `hospital.settings.manage`,
  `hospital.support_access.approve`, `audit.read`) can be granted only by someone who holds
  them.
* Every grant, revoke and deactivation is audited in the same transaction.

## Not yet enforced (planned)
* Record-level assignment checks (doctor ↔ assigned patient, nurse ↔ assigned ward): Phases 3 and 6.
* Purpose-of-use and consent checks for cross-hospital clinical access: Phase 3.
