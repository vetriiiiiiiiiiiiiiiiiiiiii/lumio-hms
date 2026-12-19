# Lumio HMS — Development Progress

Read this first when resuming work. Update it at the end of every session.

## Current state
**Phase 1 — Foundation: complete (2026-12-18).** **Prototype website + hospital app: built
(2026-12-19), not yet deployed.** Next: deploy to hms.lumiodigital.store, then **Phase 2 —
Patients & Appointments.**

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

## Next: Phase 2 — Patients & Appointments (planned order)
1. Staff patient APIs under `/hospitals/:id/patients`: register (reception/phone/walk-in sources),
   search (Global ID, phone, email, name + DOB), profile, update (audited).
2. Duplicate-candidate detection (verified phone/email, identifiers, name+DOB similarity), with
   a merge request → approval (`patient.merge`) → `PatientMergeHistory` and no data loss.
3. Doctor profiles and `DoctorSchedule` / availability exceptions.
4. Appointment engine with slots, `AppointmentSlotHold` with expiry, and booking in one
   transaction. A partial unique index plus row locks prevent double booking. Status history and
   all sources (WEB, PHONE, WALK_IN, STAFF, AI_CALL). Readable appointment IDs (sequence).
5. Concurrency test: N parallel bookings for one slot → exactly 1 succeeds.
6. Reception dashboard APIs (tabs/filters from live queries).
7. `@lumio/api-client` and the Next.js patient portal foundation (register, login, MFA, booking).

## How to resume
```bash
corepack enable && pnpm install
pnpm db:local                      # separate terminal
pnpm build && pnpm test && pnpm test:e2e
```
