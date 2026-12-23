# Lumio HMS — API Specification (v1)

Base path: `/api/v1`. JSON only. The live OpenAPI document is served at `/api/docs` (UI) and
`/api/docs/openapi.json` when Swagger is enabled (default outside production). The OpenAPI
request schemas are generated from the same Zod schemas that validate requests.

## Conventions
* **Auth**: `Authorization: Bearer <accessToken>` (15 min). Refresh with `POST /auth/refresh`.
* **Hospital scope**: every hospital-operational route is `/hospitals/{hospitalId}/...`. The
  server checks access to that hospital on every call. A hospital id in a request body is never
  trusted.
* **Request id**: send `X-Request-Id` (8–64 chars `[A-Za-z0-9-]`) or one is generated. It is
  echoed in the response and in error bodies.
* **Pagination**: `?page=1&pageSize=25` (max 100) → `{ items, page, pageSize, total }`.
* **Timestamps**: ISO-8601 UTC. Clients render in the hospital's `timezone`.
* **Idempotency** (Phase 5+): `Idempotency-Key` header on payment/booking writes.

## Errors
```json
{ "error": { "code": "PERMISSION_DENIED", "message": "…", "statusCode": 403, "requestId": "…", "details": [] } }
```
| HTTP | code | Meaning |
|------|------|---------|
| 400 | `VALIDATION_FAILED` | `details[]` lists `{ path, message }` |
| 400 | `TOKEN_INVALID` | Reset/verification link invalid, used or expired |
| 401 | `AUTH_REQUIRED`, `AUTH_TOKEN_INVALID`, `AUTH_SESSION_REVOKED` | Sign in again |
| 401 | `AUTH_INVALID_CREDENTIALS` | Generic: never says which part was wrong |
| 401 | `AUTH_REFRESH_INVALID` | Refresh token invalid/expired/replayed (replay revokes the session) |
| 401 | `MFA_CODE_INVALID`, `MFA_CHALLENGE_INVALID` | |
| 403 | `PERMISSION_DENIED` | Missing permission in this scope |
| 403 | `HOSPITAL_ACCESS_DENIED` | No access to this hospital (audited) |
| 403 | `HOSPITAL_NOT_ACTIVE` | Hospital suspended/inactive |
| 403 | `MFA_ENROLLMENT_REQUIRED` | Privileged role must enrol MFA first |
| 403 | `ROLE_ASSIGNMENT_DENIED` | Privilege-escalation guard |
| 403 | `AUTH_ACCOUNT_DISABLED` | |
| 404 | `NOT_FOUND` | |
| 409 | `CONFLICT`, `AUTH_EMAIL_IN_USE`, `STAFF_EXISTS`, … | |
| 423 | `AUTH_ACCOUNT_LOCKED` | Too many failures; retry later or reset password |
| 429 | `RATE_LIMITED` | |
| 500 | `INTERNAL_ERROR` | No internals leaked; see `requestId` in server logs |

Phase 3 adds: `CARE_RELATIONSHIP_REQUIRED`, `NOT_TREATING_DOCTOR`, `NOT_HOSPITAL_STAFF` (403);
`CONSULTATION_FINALIZED`, `CONSULTATION_NOT_FINALIZED`, `CONSULTATION_INCOMPLETE`,
`DRAFT_PRESCRIPTION_OPEN`, `ALLERGY_CONFLICT`, `ALLERGY_EXISTS`, `PRESCRIPTION_FINALIZED`,
`PRESCRIPTION_NOT_FINALIZED`, `PRESCRIPTION_CLOSED`, `PRESCRIPTION_EMPTY`, `REVISION_EXISTS`,
`RECORD_CLOSED`, `FOLLOW_UP_EXISTS`, `FOLLOW_UP_CLOSED`, `SELF_REFERRAL`, `VISIT_CLOSED`, `TESTS_PENDING`, `CONSULTATION_OPEN`,
`PATIENT_MERGED`, `NO_CHANGES`, `INVALID_STATUS_TRANSITION` (409/422);
`DOCTOR_NOT_IN_HOSPITAL`, `DEPARTMENT_NOT_IN_HOSPITAL` (422).

## Endpoints implemented (Phase 1)

### Health
| Method | Path | Access |
|---|---|---|
| GET | `/health` | public (liveness) |
| GET | `/health/ready` | public: database, background worker, outbox backlog, last run of each job, release, uptime; 503 when the database is down, `degraded` (200) when work is stalled or queuing |

### Auth
| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/auth/login` | public, rate-limited | → tokens, or `{ mfaRequired: true, challengeToken }` |
| POST | `/auth/mfa/verify` | public, rate-limited | `{ challengeToken, code }` → tokens |
| POST | `/auth/refresh` | public, rate-limited | rotates refresh token |
| POST | `/auth/register` | public, rate-limited | patient self-registration → `{ globalPatientId, verificationEmailSent }` |
| POST | `/auth/password/forgot` | public, rate-limited | always 202 |
| POST | `/auth/password/reset` | public, rate-limited | also used for staff invitations |
| POST | `/auth/verify-email` | public, rate-limited | |
| GET | `/auth/me` | authenticated (allowed while MFA pending) | profile, accessible hospitals with roles and effective `permissions` per hospital (clients use it to show menus; the API still checks every call) |
| GET | `/directory/hospitals` | public | Active hospitals with public contact details and their active clinical, diagnostic and pharmacy departments. No staff or patient data. |
| POST | `/auth/verify-email/resend` | authenticated | |
| POST | `/auth/password/change` | authenticated | ends other sessions |
| POST | `/auth/logout` | authenticated | revokes current session |
| POST | `/auth/logout-all` | authenticated | revokes all sessions |
| GET | `/auth/sessions` | authenticated | active sessions, `current` flag |
| DELETE | `/auth/sessions/{sessionId}` | authenticated | own sessions only |
| GET | `/auth/login-history` | authenticated | last 50 attempts |
| POST | `/auth/mfa/setup` | authenticated | returns secret + otpauth URI once |
| POST | `/auth/mfa/enable` | authenticated | `{ code }` |
| POST | `/auth/mfa/disable` | authenticated | `{ code, password }`; refused for privileged roles |

### Platform & organization
| Method | Path | Access |
|---|---|---|
| GET/POST | `/organizations` | `platform.organizations.manage` |
| GET | `/hospitals` | authenticated → accessible hospitals (all, for `platform.hospitals.manage`) |
| POST | `/hospitals` | `platform.hospitals.manage`, or `organization.hospitals.manage` for that org |
| PATCH | `/hospitals/{hospitalId}/status` | `platform.hospitals.manage` (`{ status, reason }`) |

### Hospital-scoped
| Method | Path | Permission |
|---|---|---|
| GET | `/hospitals/{hospitalId}` | `hospital.read` |
| GET | `/hospitals/{hospitalId}/departments` | `department.read` |
| POST | `/hospitals/{hospitalId}/departments` | `department.manage` |
| GET | `/hospitals/{hospitalId}/staff` | `staff.read` |
| POST | `/hospitals/{hospitalId}/staff` | `staff.manage` (+ escalation guard) |
| POST | `/hospitals/{hospitalId}/staff/{staffId}/roles` | `staff.manage` |
| DELETE | `/hospitals/{hospitalId}/staff/{staffId}/roles/{roleCode}` | `staff.manage` |
| POST | `/hospitals/{hospitalId}/staff/{staffId}/deactivate` | `staff.manage` |
| GET | `/hospitals/{hospitalId}/audit-logs` | `audit.read` (filters: action, entityType, actorUserId, from, to) |

### Hospital-scoped — Phase 2 (patients, doctors, appointments)
| Method | Path | Permission |
|---|---|---|
| GET | `/hospitals/{id}/patients?q=` | `patient.search` (ID, phone, email or name; contacts masked; audited without the query text) |
| POST | `/hospitals/{id}/patients/duplicate-check` | `patient.register` |
| POST | `/hospitals/{id}/patients` | `patient.register` (409 `POSSIBLE_DUPLICATE` with candidates unless `acknowledgePossibleDuplicates`) |
| GET | `/hospitals/{id}/patients/{patientId}` | `patient.read` (audited) |
| PATCH | `/hospitals/{id}/patients/{patientId}` | `patient.update` (reason required) |
| GET / POST | `/hospitals/{id}/patient-merges` | `patient.read` / `patient.update` |
| POST | `/hospitals/{id}/patient-merges/{requestId}/decision` | `patient.merge`, and not the requester |
| GET | `/hospitals/{id}/doctors` | `appointment.read` |
| PUT | `/hospitals/{id}/doctors/{staffId}/profile` | `staff.manage` |
| GET / POST / DELETE | `/hospitals/{id}/doctors/{staffId}/schedules[/{scheduleId}]` | read: `appointment.read`; write: `schedule.manage` |
| GET / POST / DELETE | `/hospitals/{id}/doctors/{staffId}/exceptions[/{exceptionId}]` | read: `appointment.read`; write: `schedule.manage` |
| GET | `/hospitals/{id}/doctors/{staffId}/slots?date=` | `appointment.read` |
| GET | `/hospitals/{id}/appointments?tab=&date=&doctorStaffId=&departmentId=&source=&status=` | `appointment.read` |
| GET | `/hospitals/{id}/appointments/stats?date=` | `appointment.read` |
| GET | `/hospitals/{id}/appointments/{appointmentId}` | `appointment.read` (includes status history) |
| POST | `/hospitals/{id}/appointments` | `appointment.create` (source PHONE, STAFF or WALK_IN; `checkInNow`) |
| POST | `/hospitals/{id}/appointments/{appointmentId}/cancel` | `appointment.cancel` |
| POST | `/hospitals/{id}/appointments/{appointmentId}/reschedule` | `appointment.update` |
| POST | `/hospitals/{id}/appointments/{appointmentId}/check-in` | `appointment.checkin` (creates the visit and token) |
| POST | `/hospitals/{id}/appointments/{appointmentId}/status` | `queue.read` + treating doctor or `queue.manage`; `NO_SHOW` needs `appointment.checkin` |
| GET | `/hospitals/{id}/queue?doctorStaffId=` | `queue.read` |

### Public directory (no sign-in)
| Method | Path | Notes |
|---|---|---|
| GET | `/directory/hospitals` | Active hospitals and clinical departments |
| GET | `/directory/hospitals/{id}/doctors?departmentId=` | Doctors taking appointments |
| GET | `/directory/hospitals/{id}/doctors/{staffId}/slots?date=` | Availability only, no patient data |

### Patient portal (self)
| Method | Path | Notes |
|---|---|---|
| GET/PUT | `/patients/me/health-profile` | `self.profile.manage` | Health answers, address and emergency contact of the active profile; blank contact details keep what is on file |
| GET | `/patients/me/appointments` | `{ upcoming, past }` across all hospitals |
| POST | `/patients/me/appointment-holds` | Hold a slot for 5 minutes (max 2 active). `rescheduleOf` when moving a booking |
| DELETE | `/patients/me/appointment-holds/{holdId}` | Release a hold |
| POST | `/patients/me/appointments` | Confirm a hold (source WEB) |
| POST | `/patients/me/appointments/{id}/cancel` | Own appointment only |
| POST | `/patients/me/appointments/{id}/reschedule` | Same doctor, via a new hold |

Error codes added in Phase 2:
* Patients: `POSSIBLE_DUPLICATE`, `PATIENT_INACTIVE`, `PATIENT_MERGED`, `NO_CHANGES`.
* Merges: `MERGE_ALREADY_REQUESTED`, `ALREADY_DECIDED`, `SAME_PERSON_APPROVAL`, `PORTAL_ACCOUNT_CONFLICT`, `APPOINTMENT_CONFLICT`.
* Schedules: `SCHEDULE_OVERLAP`, `DOCTOR_NOT_IN_DEPARTMENT`, `HAS_BOOKINGS`.
* Booking: `DOCTOR_NOT_ACCEPTING`, `SLOT_NOT_AVAILABLE`, `SLOT_IN_PAST`, `SLOT_FULL`, `OUTSIDE_BOOKING_WINDOW`, `DUPLICATE_BOOKING`, `HOLD_EXPIRED`, `TOO_MANY_HOLDS`, `SAME_SLOT`, `DIFFERENT_DOCTOR`.
* Status changes: `INVALID_STATUS_TRANSITION`, `NOT_APPOINTMENT_DAY`, `TOO_EARLY_FOR_NO_SHOW`, `TOO_LATE_TO_CANCEL`, `TOO_LATE_TO_CHANGE`.

### Hospital-scoped — Phase 3 (consultations and clinical records)
Clinical access needs a care relationship: the staff member's own visit with the patient, an
appointment with them (last 365 days or upcoming), or an open/accepted referral to them or their
department. Without one, reads fail with `CARE_RELATIONSHIP_REQUIRED` unless the request carries
`breakGlassReason` (≥ 10 characters), which is audited as `clinical.break_glass`. Every clinical
read is audited as `clinical.read`. Records from other hospitals are returned only with the
patient's `CROSS_HOSPITAL_SHARING` consent; allergies are always shared.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/doctor/worklist` | `consultation.read` | Today's checked-in visits for the signed-in doctor, open referrals, unfinished drafts |
| GET | `/visits/:id/consultation-workspace` | `consultation.read` | Visit, patient banner (allergies, conditions), consultation, diagnoses, vitals, notes, prescriptions, follow-up, referrals |
| POST | `/visits/:id/consultation` | `consultation.write` | Start (treating doctor only) |
| PATCH | `/consultations/:id` | `consultation.write` | Save draft |
| POST | `/consultations/:id/finalize` | `consultation.write` | Needs a chief complaint, an assessment or diagnosis, and no draft prescription. Completes the visit and appointment |
| POST | `/consultations/:id/amend` | `consultation.write` | New version with a reason |
| GET | `/consultations/:id/versions` | `consultation.read` | |
| POST | `/consultations/:id/diagnoses` · PATCH `/diagnoses/:id` | `consultation.write` | |
| POST | `/visits/:id/notes` | `consultation.read` + (`consultation.write` or `nursing.observation.write`) | Append-only |
| GET/POST | `/patients/:id/vitals` · POST `/vitals/:id/entered-in-error` | read: `patient.clinical.read`; write: `consultation.write` or `nursing.observation.write` | |
| GET/POST | `/patients/:id/allergies` · POST `/allergies/:id/status` | same as vitals | |
| GET/PUT | `/patients/:id/health-profile` | read `patient.clinical.read`; write same as vitals | The patient's own answers to the new-patient questions. Reception sends them once, as `health` in POST `/patients`, and cannot read them |
| GET/POST | `/patients/:id/medical-history` · POST `/medical-history/:id/status` | same as vitals | |
| GET | `/patients/:id/timeline` | `patient.clinical.read` | `kinds`, `from`, `to`, `allHospitals`, `limit` |
| POST | `/consultations/:id/prescriptions` · PUT/DELETE `/prescriptions/:id` · POST `/prescriptions/:id/revise` | `prescription.create` | Drafts and revisions |
| POST | `/prescriptions/:id/finalize` | `prescription.finalize` | `ALLERGY_CONFLICT` unless `overrideAllergyReason` is given (audited) |
| POST | `/prescriptions/:id/cancel` | `prescription.finalize` | With reason |
| GET | `/prescriptions/:id/print` | `consultation.read` | Data for the printable prescription |
| POST | `/visits/:id/follow-up` · `/visits/:id/referrals` | `consultation.write` | |
| GET | `/follow-ups` · POST `/follow-ups/:id/book` · `/follow-ups/:id/cancel` | `appointment.read` (+ `appointment.create` or `consultation.write` to book) | Booking goes through the appointment engine |
| POST | `/referrals/:id/respond` | `consultation.read` | Receiving doctor accepts or declines |

Portal (self): `GET /patients/me/visits`, `/patients/me/prescriptions`,
`/patients/me/prescriptions/:id`, `/patients/me/health-summary`, `/patients/me/timeline`. Only
finalized consultations the doctor released, and finalized/superseded/cancelled prescriptions
(never drafts), are returned.

### Hospital-scoped — Phase 4 (laboratory and radiology)
All under `/hospitals/:hospitalId`. Doctors outside the care relationship get 403 `CARE_RELATIONSHIP_REQUIRED` unless they pass `breakGlassReason` (audited).

| Method | Path | Permission |
|---|---|---|
| GET | `/lab/tests`, `/lab/packages` (`?q=&includeInactive=`) | `hospital.read` + any of `investigation.order`, `lab.order.read`, `lab.catalogue.manage` |
| POST, PATCH | `/lab/tests[/:id]`, `/lab/packages[/:id]` | `lab.catalogue.manage` |
| GET | `/radiology/services` | `hospital.read` + any of `investigation.order`, `radiology.order.read`, `radiology.catalogue.manage` |
| POST, PATCH | `/radiology/services[/:id]` | `radiology.catalogue.manage` |
| GET | `/visits/:visitId/investigations` | `consultation.read` (+ care) — only verified versions are shown |
| GET | `/doctor/results` | `report.review` — critical alerts, unreviewed lab and scan results |
| POST | `/visits/:visitId/lab-orders` | `investigation.order` (treating doctor, open visit) |
| GET | `/lab/worklist?stage=collect\|receive\|enter\|verify\|release\|done\|all&q=&date=` | `lab.order.read` |
| GET | `/lab/critical-alerts`, `/lab-orders/:id` | `lab.order.read` |
| POST | `/lab-orders/:id/samples`, `/lab-samples/:id/receive`, `/lab-samples/:id/reject` | `lab.sample.manage` |
| PUT | `/lab-order-items/:id/results` (`submit: true` sends for verification) | `lab.result.enter` |
| POST | `/lab-order-items/:id/verify` (`release: true` also needs `lab.report.release`), `/send-back`, `/correct` | `lab.result.verify` |
| POST | `/lab-order-items/:id/cancel` | `lab.order.read` + (`investigation.order` as ordering doctor, or `lab.sample.manage`) |
| POST | `/lab-orders/:id/release` | `lab.report.release` |
| POST | `/lab-orders/:id/review`, `/lab-critical-alerts/:id/acknowledge` | `report.review` |
| POST | `/visits/:visitId/radiology-orders` | `investigation.order` |
| GET | `/radiology/worklist?status=&modality=`, `/radiology-orders/:id` | `radiology.order.read` |
| GET | `/radiology/staff` | `radiology.schedule.manage` |
| POST | `/radiology-orders/:id/schedule`, `/start`, `/complete` | `radiology.schedule.manage` |
| POST | `/radiology-orders/:id/priority`, `/cancel` | `radiology.order.read` + (ordering doctor or `radiology.schedule.manage`) |
| PUT | `/radiology-orders/:id/report`; POST `/correct` | `radiology.report.write` |
| POST | `/radiology-orders/:id/verify` | `radiology.report.verify` |
| POST | `/radiology-orders/:id/review` | `report.review` |
| POST | `/radiology-orders/:id/attachments` (multipart `file`; PDF, JPEG, PNG, DICOM; contents checked) | `radiology.order.read` + `radiology.schedule.manage` or `radiology.report.write` |
| GET | `/radiology-attachments/:id/download` (no-store, audited) | `radiology.order.read` (+ care for clinicians) |

Patient portal (`self.records.read`): `GET /patients/me/lab-reports[/:id]`, `/patients/me/radiology-reports[/:id]`,
`/patients/me/radiology-attachments/:id/download`. Only released versions; a result being corrected shows the last
released version with `underCorrection: true`.

Error codes: `CODE_TAKEN`, `DUPLICATE_TEST`, `DUPLICATE_SERVICE`, `DUPLICATE_PARAMETER`, `TEST_NOT_AVAILABLE`,
`PACKAGE_NOT_AVAILABLE`, `SERVICE_NOT_AVAILABLE`, `NOT_TREATING_DOCTOR`, `NOT_ORDERING_DOCTOR`, `VISIT_CLOSED`,
`PATIENT_MERGED`, `ITEM_NOT_IN_ORDER`, `INVALID_STATUS_TRANSITION`, `STATUS_CHANGED`, `SAMPLE_IN_USE`,
`UNKNOWN_PARAMETER`, `VALUE_NOT_NUMERIC`, `VALUE_NOT_ALLOWED`, `RESULTS_INCOMPLETE`,
`NOTHING_TO_RELEASE`, `NOTHING_TO_REVIEW`, `ALREADY_ACKNOWLEDGED`, `TIME_IN_PAST`, `STAFF_NOT_ELIGIBLE`,
`SLOT_CONFLICT`, `OVERRIDE_NOT_ALLOWED`, `NO_CHANGES`, `REPORT_FINAL`, `IMPRESSION_REQUIRED`, `FILE_REQUIRED`,
`FILE_TYPE_NOT_ALLOWED`, `FILE_TYPE_MISMATCH`, `FILE_TOO_LARGE`, `CARE_RELATIONSHIP_REQUIRED`.

### Pharmacy & inventory (Phase 5) — under `/hospitals/:hospitalId`
| Method | Path | Access |
|---|---|---|
| GET | `/medicines?q=&includeInactive=` | `hospital.read` + (`inventory.read`, `inventory.manage` or `pharmacy.prescription.read`) |
| POST / PATCH | `/medicines`, `/medicines/:id` (price changes audited) | `inventory.manage` |
| GET / POST | `/suppliers` | `inventory.read` / `inventory.manage` |
| GET | `/warehouses` (own, plus other hospitals' of the organization as transfer targets, `mine` flag) | as medicines |
| GET | `/inventory/stock?warehouseId=&q=&filter=all\|low\|expiring\|expired&days=`, `/inventory/alerts` | as medicines |
| PUT | `/inventory/trays` `{ warehouseId, medicineId, location }` (empty clears) | `inventory.manage` or `pharmacy.dispense` — where a medicine is kept in a store; returned as `trays` on stock, `tray` on suggestions and expiry |
| GET | `/inventory/expiry?days=` (1–365, default 90) | `inventory.read` — batches on hand expired or expiring, soonest first, with cost and totals per stage |
| GET | `/inventory/ledger?warehouseId=&batchId=&medicineId=` | `inventory.read` |
| GET | `/inventory/reconciliation` (balance vs ledger sum per batch) | `inventory.manage` |
| GET / POST | `/inventory/receipts`, GET `/inventory/receipts/:id` | `inventory.read` / `inventory.manage` |
| POST | `/inventory/adjustments` (signed quantity; DAMAGED/EXPIRED only remove) | `inventory.manage` |
| GET / POST | `/stock-transfers`, GET `/stock-transfers/:id` (either hospital of the transfer) | `inventory.read` / `inventory.manage` |
| POST | `/stock-transfers/:id/approve` (not by the requester) | `inventory.transfer.approve` |
| POST | `/stock-transfers/:id/dispatch`, `/cancel` (sending hospital), `/receive` (receiving hospital) | `inventory.manage` |
| GET | `/pharmacy/queue?status=waiting\|QUEUED\|READY\|DISPENSED\|CANCELLED\|all&q=&date=` | `pharmacy.prescription.read` |
| GET | `/pharmacy/formulary?q=&inStock=` (medicines with free, unexpired pharmacy stock) | `hospital.read` + (`prescription.create` or `pharmacy.prescription.read`) |
| POST | `/pharmacy/dispensations` (token for a finalized prescription), `/:id/cancel` | `pharmacy.token.manage` |
| GET | `/pharmacy/dispensations/:id`, `/:id/suggestions` (with other brands of the same generic, strength and form), `/:id/assist` (allergies, course quantity, already collected) | `pharmacy.prescription.read` |
| POST | `/pharmacy/dispensations/:id/prepare` (FEFO reservation), `/:id/dispense` (optional `identityChecked`, `counselled`, audited) | `pharmacy.dispense` — 409 `ALLERGY_CONFLICT` unless the line has `allergyChecked` |

Patient portal: `GET /patients/me/medicines` (`self.records.read`) — token and status only, no batch data.

### Billing (Phase 5) — under `/hospitals/:hospitalId/billing`
| Method | Path | Access |
|---|---|---|
| GET | `/services` | `hospital.read` + (`billing.invoice.read`, `billing.invoice.create` or `hospital.settings.manage`) |
| POST / PATCH | `/services`, `/services/:id` | `hospital.settings.manage` |
| GET | `/due` (today's outpatients who still owe something, with their stage) | `billing.invoice.read` |
| GET | `/patients/:patientId/visits` (recent visits here with unbilled amount), `/visits/:visitId/charges` | `hospital.read` + (`billing.invoice.read` or `billing.invoice.create`) |
| GET | `/invoices?status=DRAFT\|FINALIZED\|CANCELLED\|unpaid\|all&q=&patientId=&from=&to=`, `/invoices/:id` | `billing.invoice.read` |
| POST | `/invoices`, `/invoices/:id/visit-charges`, `/invoices/:id/items`, `/invoices/:id/finalize`, `/invoices/:id/cancel`; DELETE `/invoices/:id/items/:itemId` | `billing.invoice.create` (cancelling a finalized invoice also needs `billing.refund.process`) |
| PUT | `/invoices/:id/items/:itemId/discount` (reason required, approver recorded, audited) | `billing.discount.approve` |
| POST | `/invoices/:id/payments` (`idempotencyKey` required; replays return the first result) | `billing.payment.receive` |
| POST | `/invoices/:id/refunds` (idempotent, audited) | `billing.refund.process` |
| GET | `/session`; POST `/session/open`, `/session/close` | `billing.payment.receive` |
| GET | `/sessions?date=`, `/reports/daily?date=` | `billing.reconcile` |

Patient portal: `GET /patients/me/invoices[/:id]` (`self.billing.read`) — finalized and cancelled invoices only, staff names removed.

Error codes: `CODE_TAKEN`, `NAME_TAKEN`, `WAREHOUSE_NOT_FOUND`, `SUPPLIER_NOT_FOUND`, `MEDICINE_NOT_AVAILABLE`, `DUPLICATE_BATCH`,
`BATCH_EXPIRED`, `BATCH_EXPIRY_MISMATCH`, `INVALID_ADJUSTMENT`, `INSUFFICIENT_STOCK`, `SAME_WAREHOUSE`, `BATCH_NOT_IN_WAREHOUSE`,
`SELF_APPROVAL`, `NOT_SENDING_HOSPITAL`, `NOT_RECEIVING_HOSPITAL`, `MEDICINE_NOT_IN_CATALOGUE`, `PRESCRIPTION_NOT_FINAL`,
`ALREADY_QUEUED`, `ITEM_NOT_IN_DISPENSATION`, `ITEMS_INCOMPLETE`, `NOTHING_TO_DISPENSE`, `DRAFT_EXISTS`, `VISIT_PATIENT_MISMATCH`,
`NO_VISIT`, `SERVICE_NOT_AVAILABLE`, `INVOICE_NOT_DRAFT`, `INVOICE_NOT_FINALIZED`, `DISCOUNT_TOO_LARGE`, `EMPTY_INVOICE`,
`PAYMENTS_HELD`, `OVERPAYMENT`, `NO_OPEN_SESSION`, `IDEMPOTENCY_KEY_REUSED`, `PAYMENT_NOT_ON_INVOICE`, `REFUND_EXCEEDS_PAYMENT`,
`SESSION_ALREADY_OPEN`.

### IPD and nursing (Phase 6) — under `/hospitals/:hospitalId`
| Method | Path | Access |
|---|---|---|
| GET | `/wards`, `/beds?wardId=&status=` | `hospital.read` + (`admission.read` or `bed.manage`) |
| POST / PATCH | `/wards`, `/wards/:id`; POST `/wards/:id/beds` | `bed.manage` |
| PUT | `/beds/:id/status` (AVAILABLE / CLEANING / MAINTENANCE) | `bed.manage`, or ward staff for cleaning |
| GET | `/admissions?status=current\|all\|…&q=&wardId=&mine=`, `/admissions/:id` | `admission.read` |
| POST | `/admissions`, `/admissions/:id/admit`, `/transfer`, `/cancel`, `/discharge` | `admission.manage` |
| POST | `/admissions/:id/approve-discharge`; PUT `/discharge-summary`; POST `/discharge-summary/finalize`, `/release` | `admission.discharge.approve` (attending doctor only) |
| GET | `/nurses`; POST `/admissions/:id/nurses`; DELETE `/admissions/:id/nurses/:assignmentId` | `nursing.assign` |
| GET | `/admissions/:id/chart?breakGlassReason=`, `/admissions/:id/mar?date=` | `patient.clinical.read` + care relationship |
| POST | `/admissions/:id/observations` | `nursing.observation.write` (assigned nurse) |
| POST | `/admissions/:id/notes` | nurse or doctor caring for the patient |
| POST | `/admissions/:id/medication-orders`, `/medication-orders/:orderId/stop` | `prescription.create` (doctor caring for the patient) |
| POST | `/admissions/:id/administrations` | `nursing.medication.administer` (assigned nurse) |

Patient portal: `GET /patients/me/admissions` (`self.records.read`) — discharge summary only when released.

Error codes: `CODE_TAKEN`, `WARD_OCCUPIED`, `BED_OCCUPIED`, `BED_MANAGE_REQUIRED`, `PATIENT_MERGED`, `ATTENDING_DOCTOR_REQUIRED`,
`DEPARTMENT_REQUIRED`, `VISIT_PATIENT_MISMATCH`, `ALREADY_ADMITTED`, `BED_NOT_AVAILABLE`, `SAME_BED`, `ADMISSION_NOT_ACTIVE`,
`NOT_ATTENDING_DOCTOR`, `DISCHARGE_SUMMARY_REQUIRED`, `DISCHARGE_NOT_APPROVED`, `NOT_A_NURSE`, `ALREADY_ASSIGNED`, `NOT_ASSIGNED`,
`TIME_IN_FUTURE`, `BEFORE_ADMISSION`, `ORDER_STOPPED`, `NOT_A_SCHEDULED_DOSE`, `DOSE_REQUIRED`, `INVALID_ADMINISTRATION`,
`DOSE_ALREADY_RECORDED`, `SUMMARY_FINAL`, `NO_SUMMARY`, `SUMMARY_NOT_FINAL`.

### Other
| Method | Path | Access |
|---|---|---|
| GET | `/roles` | authenticated staff/platform users |
| GET | `/patients/me` | patient (`self.profile.manage`) |

### Notifications and live updates (Phase 7)
| Method | Path | Access |
|---|---|---|
| GET | `/patients/me/notifications` | patient (`self.records.read`) — `{unread, items}` |
| POST | `/patients/me/notifications/:id/read`, `/patients/me/notifications/read-all` | patient (`self.records.read`) |
| GET / PUT | `/patients/me/notification-preferences` | patient (`self.profile.manage`); turning SMS/WhatsApp/calls on records consent, off withdraws it |
| GET | `/hospitals/:id/notifications/deliveries` | `notification.manage` |
| POST | `/hospitals/:id/notifications/deliveries/:deliveryId/retry` | `notification.manage` |
| GET / PUT | `/hospitals/:id/notifications/templates` | `notification.manage` |
| DELETE | `/hospitals/:id/notifications/templates/:templateId` | `notification.manage` |
| GET | `/hospitals/:id/live/events?topics=&after=` | `hospital.read`; topics limited by permission. No `after` → a starting cursor and no events |
| GET | `/platform/jobs` | platform `platform.system.read` — outbox and delivery backlog |
| WS | `/api/v1/realtime` (Socket.IO) | access token; `subscribe {hospitalId, topics?}` |

### AI receptionist (Phase 7)
| Method | Path | Access |
|---|---|---|
| GET / PUT | `/hospitals/:id/voice/config` | `voice_agent.manage` |
| GET / POST | `/hospitals/:id/voice/faqs`; PATCH `/hospitals/:id/voice/faqs/:faqId` | `voice_agent.manage` |
| GET | `/hospitals/:id/voice/calls`, `/hospitals/:id/voice/calls/:callId`, `/hospitals/:id/voice/analytics` | `voice_agent.calls.read` |
| GET | `/voice/bridge/tools` | voice bridge token — tool names and JSON Schemas |
| POST | `/voice/bridge/calls`, `/voice/bridge/calls/:callId/{screen,tools/:tool,transfer,consent,transcript,recording,end}` | voice bridge token (`Authorization: Bearer`); 503 when not configured |

Codes: `VOICE_AGENT_DISABLED`, `VOICE_BRIDGE_NOT_CONFIGURED`, `CALLER_NOT_IDENTIFIED`, `NOT_THE_CALLER`,
`AMBIGUOUS_PATIENT`, `POSSIBLE_DUPLICATE`, `ALREADY_IDENTIFIED`, `CALL_ENDED`, `EMERGENCY_ESCALATED`,
`TRANSFER_NUMBER_REQUIRED`, `CONSENT_REQUIRED`, `TEMPLATE_PLACEHOLDER`.

### Two-factor recovery and website sessions
| Method | Path | Access |
|---|---|---|
| POST | `/auth/mfa/enable` | authenticated; now **200** `{ recoveryCodes: string[10] }` (shown once) |
| POST | `/auth/mfa/verify` | public; body `{ challengeToken, code }` **or** `{ challengeToken, recoveryCode }` |
| POST | `/auth/mfa/recovery-codes` | authenticated; `{ code }` (current authenticator code) → new 10 codes, old ones stop working |
| POST | `/hospitals/:id/staff/:staffId/mfa-reset` | `staff.mfa.reset`; `{ reason ≥ 10 }` → 204 |
| POST | `/platform/users/:userId/mfa-reset` | platform `platform.users.manage`; `{ reason }` → 204 (staff and platform accounts, never patients) |

`/auth/me` adds `mfaRecoveryCodesRemaining`. Codes: `SELF_MFA_RESET`, `MFA_RESET_OUTSIDE_SCOPE`,
`MFA_RESET_DENIED`, `MFA_NOT_ENABLED`.

**Cookie sessions (patient website)**: send `X-Lumio-Session: cookie` on `/auth/login`, `/auth/mfa/verify`,
`/auth/refresh`, `/auth/logout`, `/auth/logout-all`. The refresh token is then set as cookie `lumio_rt`
(HttpOnly, SameSite=Strict, Secure in production, Path=/api/v1/auth) and left out of the JSON
(`sessionCookie: true` instead). `/auth/refresh` with an empty body uses the cookie and requires
`Origin` = the website (`ORIGIN_NOT_ALLOWED` otherwise); a reused cookie ends the session and clears
it. Without the header everything works as before (apps keep tokens in the body). `/auth/refresh` now
uses the default rate limit, not the sign-in one.

### Administration and analytics (Phase 8)
| Method | Path | Access |
|---|---|---|
| GET | `/hospitals/:id/reports/dashboard?from=&to=&departmentId=` | `reports.read` |
| GET | `/hospitals/:id/reports/staff-activity?from=&to=` | `reports.read` + `audit.read` |
| GET | `/hospitals/:id/settings` | `hospital.read` |
| PATCH | `/hospitals/:id/settings` | `hospital.settings.manage` (profile, registration number, document footer; null clears) |
| GET | `/hospitals/:id/support-access?status=` | `hospital.support_access.approve` |
| POST | `/hospitals/:id/support-access/:grantId/{approve,reject,revoke}` | `hospital.support_access.approve` |
| GET | `/platform/overview`, `/platform/errors?limit=&source=` | platform `platform.system.read` |
| GET / POST | `/platform/email-test` | platform `platform.system.read`; GET `{ configured, from }`; POST `{ to }` sends one fixed message now → `{ status: SENT \| NOT_CONFIGURED \| FAILED, error?, detail? }` |
| GET | `/platform/users`; PATCH `/platform/users/:userId/status` | platform `platform.users.manage` |
| GET / POST | `/platform/support-access`; GET `/platform/support-access/hospitals`; POST `/platform/support-access/:grantId/revoke` | platform `platform.support_access.request` |

Codes: `PERMISSION_NOT_GRANTABLE`, `SUPPORT_REQUEST_OPEN`, `SUPPORT_REQUEST_DECIDED`, `SUPPORT_ACCESS_ENDED`,
`SELF_APPROVAL`, `NOT_REQUESTED`, `PERMISSION_NOT_HELD`, `SUPPORT_CANNOT_APPROVE`, `SELF_STATUS_CHANGE`,
`LAST_SUPER_ADMIN`, `ACCOUNT_PENDING`, `NO_CHANGE`.
`/auth/me` lists a hospital with an active support grant with role `SUPPORT_ACCESS` and only the granted permissions.

### Saved documents, one email, passkeys, interoperability (2026-12-20)
| Route | Access | Purpose |
| --- | --- | --- |
| `GET /hospitals/:id/documents?patientId=|sourceId=` | `hospital.read` + per-kind permission; clinical kinds need care relationship or `breakGlassReason` | Saved PDF copies |
| `GET /hospitals/:id/documents/:docId/download` | same | Download (logged) |
| `GET /patients/me/documents`, `…/:docId/download` | self | The patient's released copies |
| `POST /auth/me/patient-profile` | signed in (staff/platform) | Add a patient profile to this account (current password) |
| `GET /auth/passkeys`, `DELETE /auth/passkeys/:id` | signed in | List / remove my passkeys |
| `POST /auth/passkeys/register/start` | signed in, authenticator code | One-time website link to add a passkey |
| `POST /auth/passkeys/link/options`, `link/register`, `link/approve` | public, website Origin + link token | Website side of a passkey link |
| `POST /auth/passkeys/sign-in/options`, `sign-in/verify` | public, website Origin + sign-in challenge | Website second step with a passkey |
| `POST /auth/passkeys/app-sign-in/start`, `app-sign-in/complete` | public, sign-in challenge / poll secret | Hospital app passkey sign-in approved in the browser |
| `GET /hospitals/:id/patients/:patientId/fhir` | `patient.clinical.read` + care relationship or `breakGlassReason` | FHIR R4 Bundle (`application/fhir+json`) of this hospital's records |
| `GET /patients/me/fhir` | self | FHIR R4 Bundle of everything released to the patient |
| `GET /hospitals/:id/radiology/orders/:orderId/pacs-studies` | `radiology.order.read` | Studies in the imaging archive; `{ connected: false }` when none; 502 `PACS_UNAVAILABLE` |
| `GET /platform/interop` | `platform.system.read` | FHIR / imaging / ABDM connection status |
| `GET /platform/abdm` | `platform.system.read` | ABDM connection details and how many hospitals have a HIP id |
| `PUT /platform/hospitals/:hospitalId/abdm` | `platform.hospitals.manage` | Set or clear a hospital's ABDM HIP id; 409 `ABDM_HIP_IN_USE` |
| `GET /hospitals/:id/patients/:patientId/abdm` | `patient.read` | The patient's ABHA (number masked), visits, linked care contexts and consents received here |
| `PUT /hospitals/:id/patients/:patientId/abha` | `patient.update` | Record an ABHA address and/or number; 409 `ABDM_ABHA_IN_USE` / `ABDM_ABHA_VERIFIED` |
| `POST /hospitals/:id/abdm/visits/:visitId/link` | `patient.update` | Link a visit to the recorded ABHA (HIP-initiated); `PENDING` until ABDM confirms. 409 `ABDM_NO_ABHA`, `ABDM_NO_HIP_ID`, `ABDM_NOTHING_TO_SHARE`, `ABDM_ALREADY_LINKED`; 503 `ABDM_NOT_CONNECTED` |
| `POST /abdm/api/v3/...` | `@Public` + gateway-signed token | ABDM gateway callbacks (discover, link init/confirm, consent notify, health-information request, on-generate-token, on_carecontext). 202; answered through the gateway's on-* APIs |
| `GET /platform/jobs` | `platform.system.read` | Now also `periodicJobs` (lease holder, last run, result per job) |

## Payments, messaging and offline entries (2026-12-20)
- `GET /patients/me/online-payment` (`self.billing.read`): `{ available, provider }`.
- `POST /patients/me/invoices/:id/online-payment` (`self.billing.pay`): creates a Razorpay order for
  what is owed; returns `keyId` (public), `orderId`, `amountPaise`, `currency`, `prefill`. 409
  `ONLINE_PAYMENT_UNAVAILABLE`, `INVOICE_NOT_PAYABLE`, `INVOICE_ALREADY_PAID`.
- `POST /patients/me/online-payments/confirm` (`self.billing.pay`) `{ orderId, paymentId, signature }`:
  `{ status: PAID, receiptNumber, replayed }`, `{ status: PENDING | FAILED }` or `{ status: NEEDS_REVIEW, reason }`.
  400 `PAYMENT_SIGNATURE_INVALID`, `PAYMENT_MISMATCH`; 502 `PAYMENT_GATEWAY_ERROR`.
- `POST /payments/razorpay/webhook` (`@Public`, requires `X-Razorpay-Signature` over the raw body).
- `GET /hospitals/:id/billing/online-payments?status=` (`billing.invoice.read`).
- Refunds of online payments (`POST …/invoices/:id/refunds`) are sent to Razorpay first; the refund
  method is the payment's; 502 if Razorpay fails (nothing recorded).
- Notification templates (`PUT /hospitals/:id/notifications/templates`) accept `providerTemplateId`,
  `providerLanguage`, `providerParams`.
- Nursing writes (`…/observations`, `…/notes`, `…/administrations`) accept `clientId` (uuid); a resend
  by the same person returns the stored entry with `replayed: true`; 409 `CLIENT_ID_REUSED` for an id
  used on another admission. Notes accept `writtenAt`; the chart shows `syncedLater`.

## Family profiles (2026-12-21)
- `GET /patients/me/profiles` (`self.profile.manage`): the account's profiles, holder first.
- `POST /patients/me/profiles` (`self.profile.manage`): add a family member. Body
  `{ fullName, dateOfBirth, gender, relationship, confirmAuthority: true }`. 409 `FAMILY_PROFILE_LIMIT`
  (3 in all), 409 `FAMILY_PROFILE_EXISTS` (same name and date of birth).
- Header `X-Lumio-Profile: <patientId>` on any patient-portal route selects the profile (default: the
  holder). Another account's profile → 404; a malformed id → 400 `PROFILE_INVALID`. Allowed by CORS.
- `GET /auth/me` adds `profiles[]` ({ id, globalPatientId, fullName, relationship, dateOfBirth, gender }).
- `POST /auth/login` accepts the patient's mobile number in `email` (works when one patient account has it).
- `POST /auth/register`: 409 `AUTH_PHONE_IN_USE` when another patient account has the mobile number.
- `POST /patients/me/appointments`: `reason` is required (3–300 characters) for new bookings.
- Staff patient search results add `familyRelationship` (SELF or the relationship; null when not on the portal).
- SMS and WhatsApp now also carry prescriptions, bills, payment receipts, lab and scan reports and discharge
  summaries: a "ready" notice naming the patient, with a portal link. Each needs its DLT/WhatsApp template id
  set on the Messages screen before it is sent.

