# Lumio HMS — Database Design

PostgreSQL 17 · Prisma 6 · schema: `prisma/schema.prisma` · migrations: `prisma/migrations/`.

## Conventions
* UUID primary keys (`@db.Uuid`). Readable business IDs come from **PostgreSQL sequences**
  (`nextReadableId()` in `@lumio/db`): `LUM-P-000001` patients. Later phases add visits, appointments,
  invoices, admissions, reports and pharmacy tokens.
* `timestamptz(3)` everywhere (UTC). `date` for dates of birth.
* Table names are snake_case (`@@map`). Columns are camelCase (quoted in SQL).
* Every operational table carries `hospitalId` with an index.
* No hard deletes of finalized clinical/financial data. State lives in status columns, and
  corrections are new versions.
* Schema changes go through migrations only (`pnpm db:migrate` in dev, `pnpm db:deploy` in prod).

## Phase 1 entities

```
Organization 1─* Hospital 1─* Department, Location, Counter, Warehouse
Hospital 1─* Staff *─1 User ; Staff *─* Department (StaffDepartment)
Staff 1─0..1 DoctorProfile, NurseProfile
User 1─* UserRole *─1 Role *─* Permission (RolePermission)
UserRole → organizationId | hospitalId (by role scope)
User 1─* UserHospitalAccess *─1 Hospital          (membership; required for hospital roles)
User 1─* Session 1─* RefreshToken ; User 1─* UserToken ; User 1─0..1 MfaConfiguration
User 1─* LoginAudit ; SupportAccessGrant (platform user ↔ hospital)
Patient 1─* PatientContact, PatientIdentifier, PatientConsent ; Patient 1─0..1 PatientPortalAccount 1─1 User
Patient ─ mergedInto → Patient ; PatientMergeHistory (survivor, merged, snapshot)
AuditLog (append-only) · IdempotencyKey · SystemError · TransactionalOutbox
```

| Group | Tables |
|-------|--------|
| Organization | organizations, hospitals, departments, locations, counters, warehouses |
| Identity & access | users, mfa_configurations, roles, permissions, role_permissions, user_roles, user_hospital_access, sessions, refresh_tokens, user_tokens, login_audits, support_access_grants |
| Patients | patients, patient_contacts, patient_identifiers, patient_consents, patient_portal_accounts, patient_merge_history |
| Staff | staff, staff_departments, doctor_profiles, nurse_profiles |
| Platform | audit_logs, idempotency_keys, system_errors, transactional_outbox |

## Constraints Prisma cannot express (hand-written in `20261218163624_init_foundation`)
| Constraint | Purpose |
|---|---|
| `patient_global_id_seq` | Concurrency-safe global patient numbers |
| Trigger `user_roles_scope_target_chk` | HOSPITAL roles need `hospitalId` only. ORGANIZATION roles need `organizationId` only. PLATFORM/PATIENT roles need neither. |
| Partial unique `user_roles_active_unique` | One active assignment per user/role/target. Revoked rows are kept for history. |
| Partial unique `user_hospital_access_one_default` | One default hospital per user |
| Partial unique `patient_contacts_one_primary` | One primary phone/email per patient |
| `users_email_lowercase`, `users_failed_login_nonneg` | Normalized email, sane counters |
| `patients_merge_consistency`, `patients_not_merged_into_self`, `patients_dob_not_future` | Merge state integrity |
| `patient_consents_withdrawn_consistency` | Withdrawal timestamp matches status |
| `support_access_approved_has_expiry`, `support_access_not_self_approved` | Support access must be time-boxed and approved by someone else |
| Triggers `audit_logs_append_only`, `audit_logs_no_truncate` | Audit log cannot be modified or truncated |

All of these are covered by `apps/api/test/database.e2e-spec.ts` or the API e2e suites.

## Sensitive data notes
* `users.passwordHash`: Argon2id. Refresh, reset and verification tokens are stored as SHA-256 only.
* `mfa_configurations.secretEncrypted`: AES-256-GCM with `FIELD_ENCRYPTION_KEY`.
  **Key rotation** needs a re-encryption job (pending).
* `audit_logs.metadata`: ids and field names only, never PHI.
* `patient_identifiers`: stores identifiers like ABHA numbers. **Do not store full Aadhaar
  numbers.** Restricted by law; requires legal review before any Aadhaar-related feature.

## Phase 2 entities (`20261219014056_phase2_appointments`)
| Model | Purpose |
|---|---|
| `DoctorSchedule` | Weekly OPD session: day of week, start/end as **local minutes** in the hospital timezone, slot length, patients per slot, validity range. |
| `DoctorAvailabilityException` | `UNAVAILABLE` (leave, whole or part day) or `EXTRA_HOURS` (an extra session on one date). |
| `AppointmentSlot` | Created on demand for a bookable time (`INSERT … ON CONFLICT`). Holds `capacity`, `bookedCount` and `heldCount`. Unique on (doctor, startAt). |
| `AppointmentSlotHold` | A 5-minute hold from the patient portal. Status `ACTIVE`, `CONSUMED`, `RELEASED` or `EXPIRED`. |
| `Appointment` | One booking. Readable `LUM-A-000001`, `source` (WEB, PHONE, WALK_IN, STAFF, AI_CALL), status, `rescheduledFromId` (one-to-one link to the appointment it replaced). |
| `AppointmentStatusHistory` | Every status change with actor and reason. **Append-only** (trigger). |
| `Visit` | Created at check-in. Readable `LUM-V-000001`, token number per doctor per local day, links the appointment. Later phases hang consultations, orders and bills off it. |
| `PatientMergeRequest` | Duplicate report → second-person approval. Approval moves contacts, identifiers, consents, appointments, visits and the portal account, then writes `PatientMergeHistory` with a snapshot. The merged record stays (status `MERGED`) for audit. |

### Phase 2 constraints Prisma cannot express (hand-written in the migration)
| Constraint | Rule |
|---|---|
| `appointment_number_seq`, `visit_number_seq` | Gap-tolerant, race-free readable IDs. |
| `appointment_slots_counts_chk` | `bookedCount + heldCount <= capacity` and both ≥ 0. The engine also takes a place with a conditional `UPDATE … WHERE bookedCount + heldCount < capacity`, so two parallel bookings for the last place cannot both succeed (tested with 10 parallel requests). |
| `appointment_slot_holds_active_uq` | One active hold per patient per slot. |
| `appointments_patient_slot_active_uq` | A patient cannot hold two live appointments in the same slot. |
| `doctor_schedules_*_chk`, `dae_*_chk` | Day 0–6, 0 ≤ start < end ≤ 1440, slot 5–240 min, capacity 1–100, validTo ≥ validFrom; extra hours need department and slot length. |
| `visits_hospitalId_doctorStaffId_queueDate_tokenNumber_key` + `visits_token_chk` | Unique token ≥ 1 per doctor per day. Tokens are numbered under a transaction advisory lock. |
| `patient_merge_requests_distinct_chk`, `patient_merge_requests_open_uq` | Cannot merge a patient into itself; only one open request per merged record. |
| `append_only_reject_mutation()` trigger on `appointment_status_history` | `UPDATE` and `DELETE` are rejected. |

Business rules enforced in the engine (and covered by e2e tests): one live appointment per patient
per doctor per local day (`DUPLICATE_BOOKING`); no booking in the past or outside a session;
a doctor on leave has no slots; deleting extra hours that have bookings is refused
(`HAS_BOOKINGS`); expired holds are released by a sweeper every 60 s and lazily on access.

## Phase 3 entities (`20261219021802_phase3_clinical`)
| Model | Purpose |
|---|---|
| `Consultation` | One per visit (`visitId` unique). Chief complaint, HPI, past history, examination, assessment, plan, follow-up instructions. `DRAFT` → `FINALIZED`; `version` counts amendments; `releasedToPatient` controls portal visibility. |
| `ConsultationVersion` | Snapshot of every finalized/amended version with the reason and author. Append-only. |
| `Diagnosis` | Text + optional ICD-10 code, type (provisional/final/differential), primary flag, status (active/resolved/entered in error with reason). |
| `Vital` | Temperature, pulse, RR, BP, SpO₂, weight, height, glucose, pain score. BMI is derived, not stored. Corrections are "entered in error" with a reason, never edits. |
| `Allergy` | Patient-level (not hospital-level): allergen, category, reaction, severity, status. Shown at every hospital for safety. |
| `MedicalHistoryEntry` | Conditions, surgeries, family, social and regular medication. Patient-level, with the recording hospital. |
| `ClinicalNote` | Free-text notes and addenda on a visit. Append-only. |
| `Prescription` / `PrescriptionItem` | `LUM-RX-000001` numbers. `DRAFT` → `FINALIZED` → `SUPERSEDED` (by a revision, linked by `supersedesId`) or `CANCELLED` (with reason). Items: medicine, strength, form, dose, route, frequency, duration, quantity, timing, instructions. |
| `FollowUp` | Recommended date from the doctor; reception books it through the appointment engine (`appointmentId` unique). `PLANNED` → `BOOKED` → `COMPLETED` / `CANCELLED`. |
| `Referral` | To a doctor, department, or outside facility; routine/urgent; `OPEN` → `ACCEPTED`/`DECLINED`/`COMPLETED`/`CANCELLED`. |

### Phase 3 constraints Prisma cannot express (hand-written in the migration)
* `prescription_number_seq` for `LUM-RX-` numbers.
* CHECKs: plausible vital ranges and at least one reading; consultation `version >= 1` and
  finalized fields set together; prescription finalized/cancelled fields consistent; item
  duration and quantity positive; a referral has exactly one kind of target; "entered in error"
  requires a reason (diagnoses, allergies, vitals).
* Partial unique indexes: one active primary diagnosis per consultation (`diagnoses_primary_uq`);
  `patient_health_profiles` holds one row of the patient's own answers; allergies may be listed only with the answer YES
  (`patient_health_profiles_allergies_chk`), and `answeredVia` is PATIENT or STAFF;
  one active allergy per patient per allergen, case-insensitive (`allergies_active_uq`); one open
  follow-up per visit (`follow_ups_open_uq`).
* Triggers: `consultation_versions` and `clinical_notes` are append-only (UPDATE/DELETE raise).
  `consultations_guard` blocks content changes to a finalized consultation unless the version is
  incremented in the same statement (the amend path), and blocks un-finalizing.
  `prescriptions_guard` / `prescription_items_guard` freeze finalized prescriptions and their
  items (only the status may move to SUPERSEDED or CANCELLED). `vitals_guard` allows only the
  "entered in error" fields to change.

## Phase 4 entities (`20261219071146_phase4_diagnostics`)
| Entity | Purpose |
|---|---|
| `LabTest`, `LabParameter`, `LabReferenceRange` | Per-hospital test catalogue. Parameters are NUMERIC, OPTION or TEXT; ranges by sex and age band with optional critical limits. Dropped parameters are deactivated, never deleted. |
| `LabPackage`, `LabPackageItem` | Bundles of tests at one price. On ordering, the package price is shared out over its tests in proportion to their list prices (in paise; the last test takes the remainder). |
| `LabOrder` (`LUM-LO-…`), `LabOrderItem` | One order per request from a visit; one item per test with a **price snapshot**, status, result version, released version and correction reason. |
| `LabSample` (`LUM-SMP-…`) | Collected specimen; several tests of the same specimen share one open sample. Rejection keeps the row with a reason. |
| `LabResult` | One row per item × parameter × **version**; value, number, unit, the reference text that applied to this patient, and flag. Locked when verified. |
| `LabVerification` | Append-only verify/send-back history (who, which version, comment). |
| `LabReport` (`LUM-LR-…`) | Report number, created the first time results of an order are released. |
| `LabCriticalAlert` | Raised for the ordering doctor when a critical value is verified; acknowledged with an optional note. |
| `RadiologyService` | Imaging catalogue: modality, body part, slot length, price, preparation instructions. |
| `RadiologyOrder` (`LUM-RO-…`, report `LUM-RR-…`) | One per examination: priority and reason, indication, schedule (+ override reason), technician, radiologist, status, report version, released version. |
| `RadiologyReport` | Versioned findings/impression; FINAL rows are frozen. |
| `RadiologyAttachment` | Private file metadata (name, type, size, SHA-256, storage key). Append-only. |

### Phase 4 constraints Prisma cannot express (hand-written in the migration)
* CHECKs: non-negative prices; option parameters must have options and `normalOptions <@ options`;
  range low ≤ high and critical limits outside the normal range; sample rejection needs a reason;
  a VERIFIED radiology order needs `verifiedAt`, a report number and a released version; a FINAL
  report needs a verifier and an impression; versions above 1 need a correction reason.
* Partial unique index `lab_samples_open_uq` on (order, lower(specimen)) where not rejected: one
  open sample per specimen per order.
* Triggers: locked `lab_results` cannot be changed or deleted; `lab_verifications` and
  `radiology_attachments` are append-only; FINAL `radiology_reports` cannot be changed or deleted;
  `lab_orders`, `lab_order_items` and `radiology_orders` cannot be deleted.
* Files are stored outside the database in private storage (`STORAGE_LOCAL_DIR`, mode 0600, keys
  `prefix/YYYY/MM/uuid`). They are only served through permission-checked, audited API routes.

## Phase 5 entities (`20261219074340_phase5_pharmacy_billing`)
- **Medicine** (per hospital, `code` unique per hospital and matched by code across hospitals on transfer),
  **Supplier**, **MedicineBatch** (batch number + expiry per medicine; prices per batch).
- **StockBalance** (warehouse × batch: `quantity`, `reserved`) and **StockTransaction**, the ledger: every
  movement is a signed row with `balanceAfter`. The ledger is the source of truth; `GET /inventory/reconciliation`
  compares each balance with the sum of its ledger rows.
- **GoodsReceipt/GoodsReceiptItem**, **StockTransfer/StockTransferItem** (REQUESTED → APPROVED → DISPATCHED → RECEIVED,
  or CANCELLED; the receiving batch is matched or created with the same number and expiry).
- **MedicineTray** (where a medicine is kept, one place per medicine and warehouse;
  `medicine_trays_location_check` 1–40 characters; row-level security by hospital).
- **StockExpiryAlert** (who was emailed about which batch and stage; unique per batch, user and stage;
  `stock_expiry_alerts_stage_check` allows DAYS_90, DAYS_30, EXPIRED; row-level security by hospital).
- **Dispensation** (one per prescription, daily token per hospital) → **DispensationItem** (one per prescription line,
  status PENDING/READY/SHORT/UNAVAILABLE/SKIPPED/DISPENSED) → **DispensationAllocation** (batch, quantity, price).
- **BillableService**; **Invoice** (DRAFT → FINALIZED, or CANCELLED) → **InvoiceItem** (source type + id, price
  snapshot, discount with reason and approver, tax); **CashierSession**; **Payment** and **Refund** (idempotency
  key unique per hospital).

Constraints in the migration SQL:
- `stock_balances`: `quantity ≥ 0`, `reserved ≥ 0`, `reserved ≤ quantity` — stock can never go negative or be over-reserved.
- `stock_transactions`: sign must match the type (receipts and returns positive, dispensing and write-offs negative);
  adjustments and write-offs need a reason. Append-only trigger.
- `medicine_batches`: batch number, expiry and medicine cannot change; batches are never deleted.
- `goods_receipts`, `goods_receipt_items`, `payments`, `refunds`: append-only.
- `dispensations`, `stock_transfers`: never deleted.
- `invoices`: amounts non-negative, `amountRefunded ≤ amountPaid`, `amountPaid − amountRefunded ≤ total`;
  a finalized invoice's amounts and lines are frozen (trigger), it cannot return to DRAFT, a cancelled
  invoice cannot change, a finalized invoice can be cancelled only when net paid is 0, and drafts cannot hold payments.
- `invoice_items`: discount ≤ gross; a discount needs a reason and an approver; only lines of a DRAFT invoice
  change (except deactivating lines of a cancelled invoice). Partial unique index
  `invoice_items_source_uq` stops a consultation, test, scan or dispensed batch being billed on two live invoices.
- `invoices_one_draft_per_visit_uq`, `cashier_sessions_open_uq` (one open counter per cashier).
- `payments`: CASH needs a cashier session; other methods need a reference.

Concurrency: preparing a dispensation reserves each batch with a row-locked
`UPDATE … SET reserved = reserved + LEAST(wanted, quantity − reserved)`, so two pharmacists can never
reserve the same units. Payments lock the invoice row; a duplicate idempotency key replays the first result.

## Phase 6 entities (`20261219125358_phase6_ipd_nursing`, `20261219130500_phase6_ipd_visit_token`)
| Model | Notes |
|---|---|
| `Ward` | Per hospital, unique code, type, `dailyRate` (CHECK ≥ 0). |
| `Bed` | Unique code per ward; status AVAILABLE / OCCUPIED / CLEANING / MAINTENANCE. |
| `Admission` | `LUM-ADM-…` (sequence `admission_number_seq`); REQUESTED → ADMITTED → DISCHARGE_APPROVED → DISCHARGED, or CANCELLED; `visitId` is the IPD visit; never deleted. |
| `BedAllocation` | One row per bed stay with the rate copied at the start; only `endAt`/`endedById` may be set once; never deleted. |
| `NursingAssignment` | Nurse ↔ admission, open while `endAt` is null; also grants care access. |
| `NursingObservation`, `NursingNote` | Append-only. |
| `MedicationOrder` | Schedule times (HH:MM) or as-needed; never edited, only stopped; never deleted. |
| `MedicationAdministration` | Append-only; unique (`orderId`, `scheduledFor`) so a dose is recorded once. |
| `DischargeSummary` | One per admission; DRAFT → FINAL; FINAL frozen except switching `releasedToPatient` on. |

Hand-written SQL: partial unique `admissions_one_active_uq` (one REQUESTED/ADMITTED/DISCHARGE_APPROVED admission
per patient and hospital); `admissions_state_chk` (timestamps match the status); partial unique
`bed_allocations_bed_open_uq` and `bed_allocations_admission_open_uq`; `btree_gist` and the exclusion constraint
`bed_allocations_no_overlap` (`bedId` WITH =, `tstzrange(startAt, endAt)` WITH &&); `nursing_assignments_open_uq`;
observation range checks requiring at least one value; medication order schedule and administration reason
checks; append-only and no-delete triggers; guards `bed_allocations_guard`, `medication_orders_guard` and
`discharge_summaries_guard`. Visits: `visits_opd_token_uq` (unique token per doctor and day for OPD only) and
`visits_token_chk` (OPD token ≥ 1, other types token 0).

## Phase 7 — notifications and AI voice (migrations `20261219141600_phase7_communication_voice`, `20261219141902_phase7_notification_vars`)
| Model | Notes |
|---|---|
| `Notification` | One per (`dedupeKey`, `patientId`) — unique, so replays never duplicate. Title, body, link, template `vars`. Never deleted; only `readAt` may change (trigger `notifications_guard`). |
| `NotificationDelivery` | One per (notification, channel). Status PENDING/SENDING/SENT/FAILED/SKIPPED, attempts, `nextAttemptAt`, masked destination, provider message id. |
| `NotificationPreference` | Unique (`patientId`, `channel`). SMS/WhatsApp/VOICE also need a `PatientConsent`. |
| `NotificationTemplate` | Hospital override or platform default (`hospitalId` null) per event and channel. |
| `VoiceAgentConfiguration` | One per hospital: on/off, numbers, languages, hours, retention, reminder calls. |
| `VoiceFaq` | Hospital-entered practical answers (en/ta). |
| `VoiceCall` | `LUM-CALL-…`; unique (`provider`, `providerCallId`); caller masked + keyed hash; status, outcome, cost. Never deleted. |
| `VoiceCallEvent`, `VoiceAgentToolExecution`, `VoiceCallTransfer`, `VoiceCallConsent` | Append-only (triggers). |
| `VoiceCallTranscript`, `VoiceCallRecording` | Never updated; deleted only by the retention job. |

Hand-written SQL: partial unique template indexes (one active default and one per hospital per event and
channel); template body check; delivery attempts ≥ 0 and `SENT` ⇔ `sentAt`; `notifications_guard`;
voice retention 1–365 days; languages ⊆ {en, ta}; call time order; append-only and no-delete triggers;
`reject_update()` on transcripts and recordings; sequence `voice_call_number_seq`.

## Phase 8 — support access rules (migrations `20261220034316_phase8_support_access`, `20261220034628_phase8_support_minutes`)
`SupportAccessGrant` gains `requestedMinutes` (15–480). Hand-written SQL: `support_access_grants_state_chk`
(timestamps and approver match the status), `support_access_grants_not_self_chk` (approver ≠ requester),
`support_access_grants_window_chk` (end within 8 hours of the decision), reason length, 1–20 permissions,
and trigger `support_access_grants_guard` (no delete; the request is never rewritten; closed grants never
change; an approved grant can only end). Dashboard figures are computed live from the transactional tables;
no analytics copies exist.

## Two-factor recovery codes (migration `20261220044427_mfa_recovery_codes`)
`mfa_recovery_codes(userId, codeHash UNIQUE, usedAt)`: HMAC-SHA256 hex only (CHECK `^[0-9a-f]{64}$`);
trigger `mfa_recovery_codes_guard` refuses un-using a used code and rewriting a hash or owner.

## Row-level security (migrations `20261220045916_hospital_row_level_security`, `20261220050107_rls_suppliers`)
Function `lumio_hospital_visible(uuid)` reads `current_setting('lumio.hospital_ids', true)`: empty or
`*` → visible; otherwise the row's hospital must be in the comma list (a malformed list fails the
uuid cast, so it can never widen access). Policy `hospital_isolation` (USING and WITH CHECK) with
ENABLE + FORCE on every table with a `hospitalId` except the shared-by-design list in SECURITY.md.
`test/rls.e2e-spec.ts` fails if a new table with `hospitalId` is neither protected nor listed. The API
sets the value per query/transaction (`common/prisma/prisma.service.ts`); the e2e suite runs as an
ordinary role (`lumio_test_app`) so every test exercises the policies.

## More than one API server (migration `20261220054713_multi_server`)
* `job_leases`: one row per background job; a server runs a job only while it holds the lease
  (`INSERT … ON CONFLICT … WHERE leasedUntil < now() OR holder = me`), so two servers never run the
  same reminder or cleanup at once. Records the last run, result and server.
* `rate_limit_hits`: shared sign-in rate limit. **UNLOGGED** (lost on a database crash, by design:
  it is short-lived counting) with `CHECK (hits >= 0)`.
* `socket_io_attachments`: large live-update messages for the Socket.IO PostgreSQL adapter.

## Saved documents (migration `20261220055951_saved_documents`)
* `documents`: one row per saved PDF (prescription, lab report, scan report, invoice, receipt,
  discharge summary). `sourceKey` is unique per record state, so replayed events save nothing twice;
  `(kind, sourceId, version)` unique. CHECKs: SHA-256 format, `version >= 1`, `sizeBytes > 0`.
* Trigger `documents_guard`: no delete; only `status`/`statusChangedAt` may change, and only from
  CURRENT to SUPERSEDED or CANCELLED (never back).
* `document_access_logs`: every download (staff or patient), append-only by trigger.
* Row-level security on `documents` (same hospital policy as the other tables).

## Passkeys (migration `20261220084911_passkeys`)
* `passkey_credentials`: WebAuthn public key, counter (`>= 0`), device type (CHECK), name. No private
  key material is ever held by the server.
* `passkey_challenges`: one-time challenges (`REGISTER`, `AUTHENTICATE`, `APP_SIGN_IN`). Link tokens and
  poll secrets stored only as SHA-256 hashes. Trigger: `usedAt` is set once and never cleared; the
  challenge, user and ceremony cannot be rewritten. CHECK `expiresAt > createdAt`.

## Online payments (migration `20261220120000_payment_gateway`)
`gateway_payments` (one row per Razorpay order): `providerOrderId` and `providerPaymentId` unique;
status CREATED → PAID / FAILED / NEEDS_REVIEW. Constraints in the SQL: amount > 0; PAID needs the
payment id and paid time; a trigger forbids deletes, any change once PAID or NEEDS_REVIEW, and
rewriting amount, invoice or order id; row-level security like other hospital tables.
`payments.receivedById` is now optional with CHECK `payments_receiver_chk`: a payment has a cashier
**or** a gateway payment. `refunds.gatewayRefundId` (unique) records Razorpay refunds.

## Provider templates (migration `20261220130000_provider_templates`)
`notification_templates` gains `providerTemplateId`, `providerLanguage` and `providerParams` (the safe
placeholders that fill the template's variables; CHECK at most 10).

## Offline nursing entries (migration `20261220150000_offline_entry_ids`)
`clientId` (unique, nullable) on `nursing_observations`, `nursing_notes` and
`medication_administrations`: the hospital app's id for an entry, so a resend stores nothing new.
`nursing_notes.writtenAt`: when a note saved offline was written; CHECK it is not more than five
minutes after the row reached the server.

## ABDM (migration `20261221090000_abdm_hip`)
* `hospitals.abdmHipId` (unique): the hospital's ABDM Health Information Provider id.
* `abdm_care_contexts`: one row per visit shared with an ABHA (`visitId` unique, `(hospitalId, referenceNumber)`
  unique; reference = visit number). `state` PENDING → LINKED/FAILED; CHECK: `linkedAt` is set exactly when LINKED.
* `abdm_link_requests`: patient-initiated links waiting for the SMS code. Only an Argon2 hash of the code is
  stored; CHECK `attempts` between 0 and 5.
* `abdm_consents`: consent artefacts received (status, hiTypes, covered visit numbers, date range, erase date,
  HIU). CHECK `dateFrom <= dateTo`.
* `abdm_transfers`: one row per health-information request (status, push host only, entries sent).
  CHECK `dateFrom <= dateTo`.
* `abdm_link_tokens`: HIP-initiated link token per (HIP id, ABHA address), encrypted with the field key, and the
  pending token request. No hospitalId column: keyed by the HIP id.
* `abdm_inbound_messages`: gateway calls stored once per `REQUEST-ID` until processed; the body is cleared when
  processed and the row deleted after three days. No hospitalId column (it carries the gateway's HIP id).
* Row-level security (forced, `hospital_isolation`) on the four tables with `hospitalId`. Gateway callbacks run
  without a hospital scope, like other system work.

## Family profiles (migration `20261221120000_family_profiles`)
* `patient_portal_accounts` now links one sign-in to several patients: `userId` is no longer unique and
  each row has `relationship` (`FamilyRelationship`: SELF, SPOUSE, FATHER, MOTHER, SON, DAUGHTER, BROTHER,
  SISTER, GRANDPARENT, GRANDCHILD, OTHER; existing rows became SELF). `patientId` stays unique: a patient
  belongs to one account at most.
* Partial unique index `patient_portal_accounts_one_self`: at most one SELF row per account.
* Trigger `patient_portal_accounts_limit` (BEFORE INSERT or UPDATE OF userId): at most 3 rows per account.
  It locks the account's `users` row first, so two profiles added at the same moment cannot both pass.
* Family members are separate `patients` rows sharing the holder's PHONE contact. They are never linked to
  existing patients automatically (the account's mobile number is not verified proof of identity).

## Planned (later migrations)
None outstanding from the original plan; interoperability (FHIR, DICOMweb) reads existing tables.

**Prescribing from stock.** `prescription_items.medicineId` is the catalogue medicine the doctor picked (nullable: typed by hand). The name, strength and
form on the row stay the clinical record; the link only preselects the medicine at the pharmacy.
