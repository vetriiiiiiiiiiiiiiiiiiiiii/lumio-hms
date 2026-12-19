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

## Planned (later migrations)
Clinical records, lab and radiology (versioned reports), pharmacy (batch ledger with a non-negative balance
CHECK), billing (immutable invoice snapshots), IPD (bed allocation exclusion constraint),
notifications, documents, and the AI voice tables listed in the master brief §20.
