# Lumio HMS — Development Progress

Read this first when resuming work. Update it at the end of every session.

## Current state
**Phase 1 — Foundation: complete (2026-12-18).** **Prototype website + hospital app: built and
released as v0.2.0 (2026-12-19).** **Phase 2 — Patients & Appointments: complete (2026-12-19).**
**Phase 3 — Doctors & OPD consultations: complete (2026-12-19).**
Server deploy is still waiting on the owner's one-time setup (docs/DEPLOYMENT.md).
Next: **Phase 4 — Laboratory & radiology.**

Automated tests: **1,526** (351 unit + 1,175 API e2e against real PostgreSQL).

## Phase 3 log (2026-12-19)
### Delivered
* Migration `20261219021802_phase3_clinical`: consultations with versions, diagnoses, vitals,
  allergies, medical history, notes, prescriptions with items and revisions, follow-ups,
  referrals. Database triggers freeze finalized consultations, prescriptions and vitals; notes and
  versions are append-only (see DATABASE_DESIGN.md).
* API module `apps/api/src/clinical`: care-relationship access with audited emergency access,
  every clinical read audited, cross-hospital records only with consent (allergies always shared),
  treating-doctor-only writes, allergy check on prescription finalize with audited override,
  amendments with reasons, follow-ups booked through the appointment engine (cancel and reschedule
  keep the link), referrals, timeline from saved records, patient portal endpoints for released
  records only.
* Hospital app: **My patients** (worklist, referrals to accept), consultation workspace (allergy
  and condition banner, vitals, autosaved notes, diagnoses, prescription editor with allergy
  override, finalize, amend, printable prescription, notes, follow-up, referral, patient timeline
  with filters, emergency access screen), reception **Follow-ups**, and **Vitals** from the OPD
  queue for nurses. Doctors land on My patients.
* Website: **My health records** (allergies and conditions, visits with released summaries,
  prescriptions, journey timeline) and a printable prescription page.
* Docs: DATABASE_DESIGN, API_SPECIFICATION (routes and error codes), WORKFLOW (W13, W14).

### Verification (2026-12-19)
* `turbo run build typecheck lint test --force`: 32/32 tasks.
* Unit: 351 (api 210, validation 128, permissions 10, shared-utils 3).
* API e2e: 1,175/1,175 in 11 suites, including `clinical` (164) and `rbac-phase3` (429 role ×
  endpoint checks).
* Browser, local database: doctor signs in to My patients → starts the walk-in's consultation →
  adds an ibuprofen allergy → records vitals → notes autosave → diagnosis → prescribing ibuprofen
  is stopped by the allergy check → changed to paracetamol and finalized as LUM-RX-000001 →
  printable prescription → consultation finalized and locked. Patient records page renders.
* Found and fixed while testing: the patient banner listed surgeries as conditions; the diagnosis
  row collapsed at narrow widths (now wraps; the side column appears only on wide screens).

### Known issues (Phase 3)
* The allergy check matches names (e.g. "Amoxicillin" vs "Amox"), not drug classes: a penicillin
  allergy does not flag amoxicillin unless the words overlap. A drug-class database is needed.
* Medicines are free text until the pharmacy catalogue (Phase 5); prescriptions will then link
  to catalogue items.
* Printing uses the system print dialog (save as PDF); server-side PDF documents come with the
  documents module.
* Screens refresh on a timer (worklist every 20 s); live updates come with Socket.IO (Phase 7).

## Phase 2 log (2026-12-19)
### Delivered
* **Schema** (`20261219014056_phase2_appointments`): doctor schedules and exceptions, slots, holds,
  appointments, append-only status history, visits with tokens, merge requests. See
  DATABASE_DESIGN.md for the hand-written constraints.
* **Booking engine** (`apps/api/src/scheduling`): one engine for WEB, PHONE, STAFF, WALK_IN (and
  AI_CALL later). Slots are computed from local-time sessions minus leave plus extra hours. Places
  are taken by a conditional update with a CHECK as a backstop. 5-minute holds with a sweeper.
  Check-in creates the visit and token under an advisory lock. Every change is audited and writes
  an outbox event.
* **Patients for staff**: search (masked contacts, audited), registration with duplicate
  detection (never auto-merges), audited corrections with a reason, merge requests that need a
  second person's approval.
* **Public directory** of doctors and live availability; **patient portal APIs** for hold,
  confirm, cancel and reschedule.
* **Hospital app**: Appointments (live stats, tabs, filters, phone/desk/walk-in booking, check-in,
  cancel, reschedule, no-show), OPD queue (call in, complete), Patients (search, register with
  duplicate review, profile, correct details, report duplicate), Doctors & schedules (profile,
  weekly sessions, leave, extra hours), Duplicate records (approve/reject). Front-desk users land
  on Appointments.
* **Patient website**: booking flow (hospital → department → doctor → date → time → confirm, with a
  hold countdown), My appointments (cancel, change time), upcoming appointments on the dashboard.
* **Permissions**: HOSPITAL_ADMIN gains `patient.search`, `patient.read`, `patient.merge`;
  RECEPTIONIST gains `patient.update`. RBAC_MATRIX.md regenerated.
* **Validation**: shared `birthDateSchema` (no future dates or >130 years) for every registration
  path; the new tests found that self-registration accepted a future date of birth.
* **Demo seed**: per hospital, a receptionist and two doctors (cardiology, general medicine) with
  Mon–Sat OPD sessions, so booking works immediately on a fresh server.

### Verification (2026-12-19)
| Check | Result |
|---|---|
| `turbo run build typecheck lint test --force` | 32/32 tasks pass |
| Unit tests | 283 (api 193, validation 77, permissions 10, shared-utils 3) |
| API e2e | 582/582 pass: appointments 62, schedules 45, staff patients 61, portal booking 32, Phase 2 RBAC matrix 338, Phase 1 44 |
| Concurrency | 10 parallel bookings for one place → exactly 1 succeeds; parallel check-ins get distinct tokens |
| Browser, hospital app (local) | Receptionist registers a new caller (LUM-P-000002), books by phone (LUM-A-000001), adds a walk-in (token 1, LUM-V-000001), which appears in the queue |
| Browser, website (local) | New patient registers, books at Hospital B with a 5-minute hold, sees it in My appointments, moves it to another time (new reference, old one marked moved) |
| Fixed during browser checks | Booking sidebar pushed off-screen by the date strip; unknown hospital/doctor IDs in a link showed a raw validation error |

### Known issues (Phase 2)
* Confirmation SMS/email are written to the outbox but not delivered until Phase 7 adds the
  delivery worker and providers.
* Screens refresh by polling (20–30 s). Socket.IO push arrives in Phase 7.
* Doctor queue matching uses the signed-in user's staff record; a doctor working in two hospitals
  sees each hospital's queue separately (by design).
* The booking window is fixed (today to 90 days ahead); per-hospital settings come in Phase 8.

## Prototype log (2026-12-19)
### Delivered
* `apps/web` (Next.js 15, Tailwind 4):
  * `/` chooser (patient / hospital).
  * `/hospital` download page for Windows, macOS and Android, which detects the visitor's OS and gives install notes.
  * `/patient` portal: register, which assigns a Global Patient ID; sign in with MFA; forgot/reset password; email verification.
  * Patient dashboard: Global ID, hospitals directory, sign out everywhere. Appointments, reports, prescriptions and bills are labelled "Coming soon".
  * Proxies `/api/v1` to the API.
* `apps/hospital-app` (React + Vite, Electron 45, Capacitor 8):
  * Sign-in, with the server address configurable; required MFA setup with a QR code.
  * Hospital switcher; menus built from the per-hospital permissions.
  * Working modules: Overview (real counts), Departments (list/add), Staff & roles (list, add with invite, grant/revoke roles, deactivate), Audit log, My account (MFA, password, sessions), Lumio platform → Hospitals (suspend/activate).
  * Planned modules are labelled "Soon".
  * Electron security: contextIsolation, sandbox, custom `app://` protocol, locked navigation.
* API:
  * Public `GET /directory/hospitals`.
  * `/auth/me` now returns permissions for each hospital.
  * The demo seed in production needs `ALLOW_DEMO_SEED=true`.
* Deployment without Docker (`infrastructure/deploy`): setup script, `lumio-hms-deploy`, systemd units, nginx site, demo seed. Docker files removed.
* GitHub Actions:
  * `ci.yml`: build, typecheck, lint, unit and e2e tests.
  * `deploy.yml`: automatic deploy after CI passes on main, over SSH, with a forced-command key restricted to `deploy <sha>`.
  * `release.yml`: on tag `v*`, builds the exe, dmg and apk and publishes a Release.

### Verification (2026-12-19)
| Check | Result |
|---|---|
| `turbo run build typecheck lint test --force` | 32/32 tasks pass |
| API e2e | 44/44 pass (adds directory and `/auth/me` permissions) |
| Website in browser | Chooser and downloads render. A patient registers and gets `LUM-P-000001`. The dashboard shows the real hospital directory. |
| Hospital app in browser and Electron | Sign-in leads to the required MFA setup; TOTP turns it on. Overview shows real counts. Adding staff gives an honest "email not configured" message. |
| macOS `.dmg` built locally | Universal (x86_64 + arm64), ad-hoc signed, 224 MB; the packaged app opens and shows the server status |
| Production rehearsal | API in `NODE_ENV=production` on :4100 using the env template: health ready, Swagger off, CORS allows `app://lumio-hms` and rejects other origins. Website on :3100: all pages and the API proxy return 200. |
| Deploy forced command | Accepts only `deploy <40-hex sha>` and rejects injection |
| GitHub Actions | CI passes; Release v0.2.0 published exe (122 MB), dmg (224 MB), apk (4 MB); download links return 200. Deploy workflow skips until secrets are set. |
| Not yet run | Deploy scripts on the real server; installing the .exe and .apk on real devices |

### Known issues (prototype)
* Installers are unsigned (SmartScreen/Gatekeeper warnings); the APK is debug-signed.
* Patient portal tokens live in `sessionStorage`, so XSS could read them. Move to httpOnly cookies before the pilot.
* Hospital app tokens are memory-only: you sign in again on every launch.
* Emails are not sent until `RESEND_API_KEY` is set on the server.
* No auto-update in the desktop app yet (Phase 8).

## Phase 1 log (2026-12-18)

### Starting point
The repository folder was empty: no code, configuration, dependencies or git repository.
The machine had Node 22.23 and npm, but no pnpm (corepack is available), Docker, PostgreSQL or Redis.

### Delivered
* pnpm 10 + Turborepo monorepo, shared strict TypeScript config, ESLint 9 flat config, Prettier.
* `@lumio/db`: Prisma schema (organization, identity & access, patients, staff, audit, outbox).
  The first migration includes hand-written constraints: patient ID sequence, role-scope trigger,
  partial unique indexes, CHECKs and append-only audit triggers. Reference seed (permissions/roles)
  and a dev-only demo seed (1 org, 2 hospitals, admins).
* `@lumio/permissions`: 72 permissions, 14 system roles, per-hospital resolution, escalation guard.
* `@lumio/validation`, `@lumio/types`, `@lumio/shared-utils`, `@lumio/ui` (tokens + Tailwind preset).
* `@lumio/local-postgres`: embedded PostgreSQL 17 for local dev and tests.
* `apps/api` (NestJS 11):
  * Auth: login with generic errors and lockout, login audit, sessions checked on every request,
    rotating refresh tokens with reuse detection, logout and logout-all, session list and revoke,
    password forgot/reset/change, email verification, TOTP MFA (encrypted secret, replay
    protection, challenge flow), MFA enforcement for privileged roles.
  * Authorization: global fail-closed guards. `@HospitalAccess / @PlatformAccess / @SelfAccess /
    @Authenticated` rules. Hospital scope comes from the URL and is verified per request. Denials
    are audited.
  * Modules: organizations, hospitals (incl. suspend/activate), departments, staff (onboarding
    with invitation email, role grant/revoke, deactivate), roles list, patient self-profile,
    hospital audit log query, health/readiness.
  * Patient portal self-registration: global `LUM-P-######` ID, contacts, consent, portal account.
    Never auto-merges.
  * Resend email adapter. It reports "not configured" honestly when no key is set.
  * Helmet security headers, CORS allowlist, rate limits, request ids, structured access logs
    without PHI, consistent error envelope, Swagger at `/api/docs`.
* Docs: all 13 required documents, plus this file and `scripts/generate-rbac-matrix.cjs`.
* Infrastructure: API Dockerfile, docker-compose (Postgres, Redis, migrate, API, Nginx), Nginx TLS
  config, encrypted backup script. **Not yet built or run** (no Docker on this machine).

### Migrations
| Migration | Applied to |
|---|---|
| `20261218163624_init_foundation` | local dev DB (`.local/pgdata`); every test run (fresh DB) |

### Verification results (2026-12-18)
| Check | Result |
|---|---|
| `pnpm typecheck` (all packages) | ✅ pass |
| `pnpm lint` (all packages) | ✅ pass (0 problems) |
| Unit tests | ✅ 23 / 23 (permissions 10, TOTP incl. RFC vectors 7, validation 3, utils 3) |
| API e2e (`pnpm test:e2e`, real PostgreSQL 17) | ✅ 43 / 43 (auth 17, isolation & RBAC 15, patients 7, database constraints 4) |
| Mutation check | Removing the hospital-membership check makes isolation tests fail (2 code assertions); the empty permission set still blocks access |
| Manual smoke test | API boots, `/health/ready` reaches DB, OpenAPI served, error envelope and CSP headers present |

### Known issues / limitations
* Emails go directly through Resend after the transaction commits, with no retry. Phase 7 moves
  them to the transactional outbox with retries.
* Staff and patient accounts are separate identities (a staff member who is also a patient
  uses a different email). Revisit if the business requires a single login.
* Registration returns 409 for an existing email (account enumeration risk, mitigated by rate
  limiting). Revisit together with phone OTP verification in Phase 2.
* Support-access grants are modelled and honoured by the resolver, but no request/approve API
  exists yet (Phase 8).
* No MFA recovery codes yet. An admin-assisted MFA reset flow is needed before pilot.
* `FIELD_ENCRYPTION_KEY` rotation is not implemented.
* Row-Level Security is not enabled yet (Phase 9 defence in depth).
* ESLint 9 is flagged deprecated upstream. Upgrade to ESLint 10 when typescript-eslint supports it.

### External credentials still required
| For | Needed |
|---|---|
| Email | Resend API key + verified sending domain |
| SMS / WhatsApp | Provider accounts, DLT registration and templates (Phase 7) |
| Telephony / AI voice | Exotel or Knowlarity account, DID numbers, STT/TTS/LLM keys (Phase 7) |
| Payments | Gateway keys + webhook secret (Phase 5) |
| Storage | S3-compatible bucket + keys (Phase 4) |
| Monitoring | Sentry DSN (Phase 9) |
| ABDM | Sandbox registration (optional, later) |

## Next: Phase 4 — Laboratory & radiology (planned order)
1. Lab catalogue per hospital: tests, parameters (units, reference ranges by sex/age), panels,
   prices. Radiology service catalogue with preparation instructions.
2. Orders from the consultation (doctor) linked to the visit; priority (routine/urgent/STAT).
3. Lab: sample collection with sample IDs, rejection with reason, result entry with automatic
   abnormal/critical flags, verification by a different person, versioned corrections.
4. Critical results: alert record and acknowledgement trail.
5. Radiology: scheduling, technician/radiologist assignment, priority override with reason,
   report drafting, verification, attachments (files stored privately).
6. Release of verified reports to the patient portal; doctor's report review; timeline events.
7. Hospital app screens (lab bench, radiology desk, doctor's results) and portal report pages.

## How to resume
```bash
corepack enable && pnpm install
pnpm db:local                      # separate terminal
pnpm build && pnpm test && pnpm test:e2e
```
