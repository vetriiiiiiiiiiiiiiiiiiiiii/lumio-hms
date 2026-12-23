# Lumio HMS — Development Progress

Read this first when resuming work. Update it at the end of every session.

## Current state
**New-patient questions, easier screens (2026-12-23):** registration is step by step at reception (patient → contact → health → confirm;
the duplicate check runs after the first step) and on the website (sign up, then `/patient/health`). Answers are in `patient_health_profiles`
(migration `20261223230000_patient_health_profile`), marked as told by the patient, not a clinician's record. Reported allergies count in the
prescribing and dispensing checks. The doctor sees "Told by the patient" and can record a reported allergy in one click. Merging two
patients now also carries allergies, medical history and answers (before, allergies stayed on the closed record). Patient home has large
action tiles; the staff app has a menu on phones and a *Larger text* switch. Shared React pieces live in `packages/ui/react`.
3,721 e2e pass. In installers from v0.3.3.

**Lab verifier merged into the lab (2026-12-23, owner's decision):** the `LAB_VERIFIER` role is gone; `LAB_TECHNICIAN` enters, checks and
releases results, in one step on screen. The four-eyes rule (`SELF_VERIFICATION`) was removed; the audit entry `lab.result.verified` records
`enteredBySamePerson`. Migration `20261223200000_lab_verifier_into_lab` moves existing verifiers to lab staff and disables the demo verifier
logins. Role-play for demonstrations at `/roleplay`. 3,703 e2e pass.

**Doctor and pharmacy linked; guided patient flow (2026-12-23):** doctors prescribe from live pharmacy stock (`/pharmacy/formulary`,
`prescription_items.medicineId`, migration `20261223170000_prescribe_from_stock`); closing the file finalizes the prescription and issues the
pharmacy token in one transaction. Revising or cancelling a prescription now withdraws a token not yet handed over (before, the old one could
still be dispensed). Pharmacist assistance: allergies, course quantity, equivalent brands, recent supply, labels, hand-over checks.
Queue shows who needs vitals; front desk shows the next stop and what is owed; billing opens on *To collect today*.
Not built: IPD deposits, insurance/TPA pre-authorisation, counter sales without a prescription. 3,914 e2e pass.

**Trays, and a broken Laboratory screen (2026-12-23):** medicines have a tray per store, shown while preparing a prescription
(migration `20261223140000_medicine_trays`). Fixed React error #321: a hook inside a callback stopped the Laboratory worklist
loading for everyone, in the browser version and in installers v0.3.0–v0.3.2. API tests could not see it; ESLint now
enforces `react-hooks/rules-of-hooks`. Every role's screens were opened in a browser with no React errors. 3,865 e2e pass.

**Medicine expiry (2026-12-23):** expiry screen, sidebar count, notice on Pharmacy/Inventory/Dashboard, and `stock-expiry` emails
at 90 days, 30 days and on expiry (migration `20261223120000_stock_expiry_alerts`). 3,849 e2e pass. Real email delivery not yet confirmed.

**Test email for the super admin (2026-12-23):** Platform overview → Email sends one fixed message and shows Resend's
answer (`/platform/email-test`). Checked against Resend with an invalid key; a real delivery is still to be tried on the server.

**Patient journey, emails and Front desk (2026-12-23):** visits show a live stage (doctor → lab/scan →
results ready → doctor → pharmacy); a visit cannot be closed by accident while tests are pending; every
step emails the patient, with the PDFs attached (`EMAIL_PATIENT_DOCUMENTS`, on by default, see
SECURITY.md); saved visit summaries (`CONSULTATION_SUMMARY`); one Front desk screen for reception.
Tests: patient-journey e2e (9), journey.spec (5). Real email with attachments not tried with Resend yet.
Installers: released as v0.3.2 (v0.3.1 and older do not have these screens).
Full run: 37 turbo tasks, 3,803 e2e tests, all passed. New logo (owner's image) on the website, hospital app,
tab icons and installer icons; Android icons are copied in by the release workflow (not built yet).

**Desktop apps checked, two-factor optional (2026-12-23):** the published v0.3.1 .exe was installed and
launched on a GitHub Windows runner, and the .dmg app was launched on macOS 27: both show the sign-in
window and reach the live API. They are unsigned, so SmartScreen/Gatekeeper blocks the first launch until
signing certificates exist. `ENFORCE_PRIVILEGED_MFA=false` is now accepted in production (default stays
`true`; the API logs a warning when off). Must be back on before real patient data. Tests:
mfa-optional e2e, env.spec.

**Hospital app in the browser (2026-12-21):** hms.lumiodigital.store/app runs the hospital app with no
install (same accounts, data and screens; staff session in its own HttpOnly cookie). The website build
copies `apps/hospital-app/dist-web` into `apps/web/public/app`. Tests: session-cookie e2e 20/20 (6 new);
breaking the staff cookie name fails 5 of them. Checked in a browser: sign-in, reload keeps the session,
nothing in browser storage, shared-number patient prompt, sign-out. The Mac .dmg (v0.3.0) was checked and
opens; the download note now gives the current macOS steps (Privacy & Security → Open Anyway).

**Phase 1 — Foundation: complete (2026-12-18).** **Prototype website + hospital app: built and
released as v0.2.0 (2026-12-19).** **Phase 2 — Patients & Appointments: complete (2026-12-19).**
**Phase 3 — Doctors & OPD consultations: complete (2026-12-19).**
**Phase 4 — Laboratory & radiology: complete (2026-12-19).**
**Phase 5 — Pharmacy, inventory & billing: complete (2026-12-19).**
**Phase 6 — IPD & nursing: complete (2026-12-19).**
**Phase 7 — Notifications, live updates & AI receptionist (HMS side): complete (2026-12-20).**
Provider connections built 2026-12-20 (Razorpay, MSG91, Meta WhatsApp, Exotel + voice bridge, S3); each
is switched off until its keys are set and none has been tried with a real account yet.
**Phase 8 — Administration, analytics & desktop app: complete (2026-12-20).**
**Phase 9 — Hardening & pilot readiness: software complete (2026-12-20).** The pilot itself needs the
owner and hospital steps in docs/PILOT_READINESS.md (server setup, backups key, credentials, pen test,
legal review, training).
**Live since 2026-12-21** at https://hms.lumiodigital.store (own folder /opt/lumio-hms, own database and
database user `lumio_hms`, auto-deploy on every push to main after CI).
**AI phone receptionist hidden (2026-12-21, owner's decision):** hidden in the hospital app behind
`apps/hospital-app/src/lib/features.ts`; the server side is kept and tested, and not running (no telephony keys).
**Family profiles (2026-12-21):** one account per mobile number, up to 3 people (holder plus two family
members), sign-in by email or mobile, "who is this for / what for / which doctor" booking, reception
chooses among the profiles on a number, SMS for appointments, prescriptions, bills, receipts, reports and
scans (each a notice with a portal link). Not tried on a real phone yet; SMS needs MSG91 + DLT templates.
**Later items (2026-12-20):** saved PDF copies, more than one API server, one email for staff and patient,
passkeys, offline mode (read-only), FHIR R4 export and the imaging archive connection: built and tested.
A real PACS is **not connected** (needs the vendor's details); ABDM is built but needs sandbox access and certification.
**Provider connections and offline saving (2026-12-20):** S3 storage, Razorpay online payments, MSG91
SMS, Meta WhatsApp, the AI receptionist voice bridge (Exotel + Sarvam + Claude), Exotel reminder calls,
and limited offline saving (vitals, nursing notes, doses): built and tested against stand-ins.
**Voice consent, call costs, S3 in backups (2026-12-20):** the receptionist asks before keeping a
recording or transcript; each call's cost is reported; the nightly backup copies the S3 bucket.
**ABDM and PACS (2026-12-21):** Lumio is now an ABDM Health Information Provider (discovery, OTP
and staff linking, consent, encrypted transfer), built from NHA's public sample code and tested against
a stand-in gateway; never run against the ABDM sandbox. PACS gained basic credentials and richer viewer links.
Automated tests now: **4,700** (923 unit + 3,777 API e2e against real PostgreSQL), all passing;
build, typecheck and lint pass for every package (37 turbo tasks).
Next: **owner steps in PILOT_READINESS.md**, then the pilot-blocking items in its section 6.

Automated tests: **4,413** (799 unit + 3,614 API e2e against real PostgreSQL), plus the CI restore drill.

## ABDM and PACS log (2026-12-21)
**Built.**
* `apps/api/src/abdm/`: Lumio as an ABDM **HIP** (Milestone 2).
  * Gateway client and inbound verification (`gateway.ts`): client-credentials session; X-CM-ID,
    REQUEST-ID, TIMESTAMP and X-HIP-ID headers; gateway tokens verified against its JWKS.
  * Discovery (ABHA on file, or verified mobile + name + gender + year of birth; never name alone).
  * Patient OTP linking: SMS code through MSG91, Argon2 hash only, 10 min, 5 tries.
  * Staff (HIP-initiated) linking: link token kept encrypted and reused until it expires.
  * Consent notify (GRANTED / REVOKED / EXPIRED / DENIED) and the health-information request.
  * Transfer: one FHIR `document` Bundle per visit and hiType, encrypted per HIU, pushed, then notify.
  * Durable inbox: stored once per REQUEST-ID, 202, processed, retried by the `abdm-inbox` job.
  * `fidelius.ts`: BouncyCastle-compatible ECDH (Curve25519 Weierstrass form via Node's X25519),
    HKDF-SHA256, AES-256-GCM; X.509 keys with explicit parameters.
* Migration `20261221090000_abdm_hip`: `hospitals.abdmHipId`, 6 ABDM tables, CHECK constraints, forced RLS on 4.
* Hospital app: *ABHA and ABDM sharing* panel on the patient profile (record ABHA, link a visit, consents
  received); HIP id per hospital on the platform *Hospitals* screen.
* PACS: HTTP basic credentials (`DICOMWEB_USERNAME`/`PASSWORD`), `{accession}` and `{patientId}` in viewer
  links, `PACS_AUTH_FAILED` for refused credentials, redirects refused.
* CI job `abdm-fidelius`: Lumio's encryption against BouncyCastle 1.78.1 (checksum-verified from Maven
  Central), both directions, five rounds.

**Where the ABDM contract came from.** ABDM's docs are JavaScript-rendered and unreadable here. Paths,
headers and messages follow NHA's public repos `NHA-ABDM/ABDM-wrapper` (v3 properties and request
classes) and `NHA-ABDM/ABDM-MOCK-HIP` (encryption). Not run against the sandbox.

**Tests.** 22 new ABDM e2e tests (stand-in gateway, HIU and MSG91; real PostgreSQL):
* token checks (wrong key, expired, forged claims);
* repeated REQUEST-ID; matching rules; hospital isolation;
* OTP flow, wrong codes and the 5-try limit;
* consent checks; decrypting the pushed documents;
* failed push; refused requests (dates, curve, bad point, expired key, unknown consent, other HIP);
* revocation; staff linking with token reuse; RBAC; inbox retry.

24 new unit tests: curve parameters, unclamped Weierstrass ECDH agreement, round trip, key formats and
rejection, the push-address guard, and viewer links.

The security route inventory caught the 7 new public routes. They are now on the approved list, with a
test that they store nothing without the gateway's token. A deliberate break of the consent's ABHA
check made an ABDM test fail.

Full run: 3,777 e2e + 923 unit, all passing; 37/37 turbo tasks.

**Not verified.**
* Anything against the real ABDM sandbox: paths, field names, error codes, the checksum format, page numbering.
* The NRCeS FHIR profiles.
* The new hospital-app panel in a browser (typecheck and lint only).
* A real PACS.

**Known gaps.**
* No ABHA creation (M1) and no HIU role.
* No discharge-summary hiType.
* The consent manager's artefact signature is not checked.
* No SMS deep-link notify.

## Voice consent, call costs and S3 backups log (2026-12-20)
### Delivered
* **Consent on the call**: when the hospital keeps recordings or transcripts, the receptionist asks after
  the greeting; only a clear yes (English or Tamil) counts; no, doubt or two unclear answers = no;
  recorded as `VoiceCallConsent`. Nothing is transcribed or recorded before a yes; the answer itself is
  not kept and never reaches the model.
* **Recordings**: both sides mixed into one 8 kHz WAV (receptionist speech cut where the caller
  interrupted, 30 min max), uploaded at the end of the call; the HMS re-checks consent and retention.
* **Call costs**: Claude tokens, speech seconds/characters and phone minutes priced from `COST_*`
  settings and sent with the call's end; no cost is reported unless every price is set.
* **S3 in the nightly backup**: `storage:mirror-from-s3` copies the bucket into the local folder that is
  archived; a failed copy fails the backup; it refuses to drop more than half the copy at once.
### Tests
* Bridge unit tests 17 → 48 (consent wording and yes/no in English and Tamil, recording mix and cut,
  cost arithmetic, consent yes/no/unclear calls end to end). S3 e2e 5 → 7 (paging, failures, wrong bucket).
* Fixed a test that counted refund audit entries across the whole database and failed only when the
  online-payments suite ran first.
* Found by CI: if the line closed while the receptionist was saying "connecting you to our staff",
  the call was remembered as "hang up". The handover decision is now stored before that message
  (also for emergencies and model-requested transfers); new test "still connects to staff when the
  line closes during the hold message" (fails without the fix). Bridge tests: 49.
### Not verified
* Real calls: whether callers understand the consent question, and Tamil yes/no recognition.
* The backup's S3 copy on the real server (`setpriv`, disk space for a full copy).

## Provider connections log (2026-12-20)
### Delivered
* **S3 storage** (`STORAGE_DRIVER=s3`): write-once uploads with SHA-256 checksum and AES256 encryption,
  `storage:copy-to-s3` to move existing files. e2e: `s3-storage.e2e-spec.ts` (5).
* **Razorpay**: patient "Pay" on the website Bills page; applied only after signature check + server
  fetch; signed webhook; one payment however often confirmed; NEEDS_REVIEW for money taken after the
  bill was paid; refunds through Razorpay; staff "Online payments" tab; permission `self.billing.pay`.
  Migration `20261220120000_payment_gateway`. e2e: `online-payments.e2e-spec.ts` (12).
* **MSG91 SMS and Meta WhatsApp**: approved provider templates per message type (template id,
  language, safe values); template editor fields. Migration `20261220130000_provider_templates`.
  e2e: `messaging-providers.e2e-spec.ts` (5).
* **Voice bridge** (`apps/voice-bridge`, new): Exotel Voicebot stream, utterance detection with
  barge-in, Sarvam speech, Claude (`claude-opus-5-5`, low effort, refusal fallbacks) limited to the
  HMS tools; emergency screen first; any failure → staff; `/exotel/after-bot` for the flow. Unit tests
  (17) with stand-in HMS, Claude API and a simulated Exotel caller. systemd unit + nginx snippet.
* **Exotel reminder calls** (`TELEPHONY_PROVIDER=exotel`), 09:00–21:00 hospital time only.
  e2e: `exotel-outbound.e2e-spec.ts` (5).
* **Limited offline saving**: vitals, nursing notes and doses queue in memory when offline, sync in
  order, stored once (`clientId`), clashes shown to the nurse; close/sign-out warn. Migration
  `20261220150000_offline_entry_ids`. e2e: `offline-sync.e2e-spec.ts` (7); app unit tests (7).
### Found and fixed by the tests
* A 90 ms click was taken as speech (minimum length counted silence); now counts voiced audio only.
* Reordering the nursing checks made writes after discharge answer "not assigned" instead of
  "admission not active"; original order restored, with replays answered only to the entry's author.
### Known issues / not verified
* No provider has been tried with a real account: Razorpay (test mode), MSG91 + DLT, WhatsApp,
  Exotel (Voicebot message format, `CustomField` → `custom_parameters`), Sarvam (request shapes), S3.
* The voice bridge needs real calls in English and Tamil (latency, recognition, interruptions).
* `setup-server.sh` inserts the nginx `/voice/` include with GNU sed; not run on the real server.
* Offline entries are lost if the window is closed anyway (by design: nothing on disk).
* (Fixed later the same day: the nightly backup now copies the S3 bucket first.)

## Later items log (2026-12-20)
### Delivered
* **More than one API server**: job leases (each background job runs on one server at a time), shared
  live updates (Socket.IO PostgreSQL adapter) and shared sign-in rate limit; deploy runs `API_INSTANCES`
  processes with rolling restarts behind an nginx upstream. Checked with two real processes: a booking on
  one reached a live screen connected to the other.
* **Saved PDF copies** (pdfkit, Noto Sans with Tamil and ₹): prescriptions, lab and scan reports,
  invoices, receipts, discharge summaries, saved after commit by the outbox relay; corrections make new
  versions, old ones kept; downloads logged; patient Documents page; "Saved copy" buttons in the app;
  backfill run by every deploy.
* **One email for staff and patient**: staff add a patient profile (password confirm); patients can be
  invited as staff and keep their profile.
* **Passkeys** as a second step (website directly; hospital app via browser approval with a matching
  code). Tested with a software authenticator using real P-256 signatures.
* **Offline mode** in the hospital app: read-only, in memory, with an "as of" banner; changes refused.
* **FHIR R4 export** (staff and patient) and **DICOMweb** archive lookup on scan orders; ABDM reported
  as not connected.
### Fixes found while building
* The WebAuthn library re-encodes a string challenge; challenges are now passed as bytes.
* Document routes declared no permission (the route-inventory test caught it); they need `hospital.read`.
* `setup-server.sh` re-runs used to overwrite the certbot HTTPS site; it now edits it in place.
### Known limits
* Offline mode cannot save anything and is lost when the app closes (by design, for shared computers).
* Passkeys need a browser on the device; the app cannot do WebAuthn itself (its address is not the website's).
* PACS lookup is tested only against a stand-in archive; ABDM is not built.

## Remaining items log (2026-12-20)
### Delivered
* **Two-factor recovery**: 10 one-time recovery codes at setup (keyed hashes, DB trigger), sign-in with a
  code, new set on demand; admin-assisted reset (`staff.mfa.reset` for hospital admins within their
  hospital; platform admins for everyone else, never patients) with reason, session end, email, audit.
  Hospital app: codes after setup, "use a recovery code" at sign-in, My account codes left, Reset buttons
  in Staff & roles and Platform accounts. Website sign-in accepts recovery codes too.
* **Fix found by the new tests**: a correct password reset the failed-attempt counter before the second
  step, so two-factor codes could be guessed without ever locking the account. Now cleared only after
  the second step succeeds.
* **Patient website sessions**: refresh token in an HttpOnly, SameSite=Strict cookie scoped to
  /api/v1/auth; access token in memory only; nothing in browser storage; Origin and header checks;
  tabs refresh one at a time. Checked in the browser (reload, second tab, parallel refreshes, sign-out).
* **PostgreSQL row-level security** on 49 hospital tables (ENABLE + FORCE), set per query/transaction by
  the Prisma client; explicit widening for consented records, transfers and merges; readiness check
  reports whether RLS is enforced. The e2e suite now runs as an ordinary database role so every test
  exercises the policies. Load test unchanged (1,154 req/s, p95 51 ms).
* **Signing-ready installers**: release workflow signs/notarizes when secrets exist (Windows, macOS,
  Android release keystore), publishes updater metadata; signed desktop builds update silently
  (electron-updater), unsigned builds keep notify-and-download. Unsigned Mac build verified locally.
* semver pinned to a patched version (pulled in by electron-updater).

### Verification
* `pnpm turbo run build typecheck lint test --force`: 33/33. Unit: api 459, validation 341,
  permissions 12, shared-utils 7, hospital-app 9 (828).
* New e2e suites: mfa-recovery 18, session-cookie 14, rls 9. Earlier full run with RLS: 3,651/3,652; the
  one failure (consented vitals/history) is fixed and its suite passes. Final full run: see CI for this push.

### Still needs the owner
* Code-signing certificates and the GitHub secrets (docs/DEPLOYMENT.md §Installers).
* Provider accounts: SMS/WhatsApp (DLT), telephony + speech + AI for the voice receptionist, payment gateway.

## Phase 9 log (2026-12-20)
### Delivered
* **Security tests** (`security.e2e-spec.ts`, 37): route inventory from the running app (every route has an
  access rule; public surface = approved list), headers, CORS, hostile input, mass assignment, token
  tampering / `alg: none`, logout and disable take effect at once, no secrets in responses, rate limiting.
* **Fixes found by them**: an oversized request body returned 500 (and was logged as a system error) —
  now 413; body-parser errors had no request id — now assigned.
* **Monitoring**: `ErrorReporter` stores every unexpected API, job and worker error scrubbed of personal
  data and secrets, and sends it to Sentry when `SENTRY_DSN` is set (envelope API, no SDK, flood limit).
  `/health/ready` reports database, worker, outbox backlog, last run of each job, release and uptime.
* **Backups**: nightly encrypted dump plus uploaded files, pre-migration backup on every deploy,
  `restore-drill.sh` (live or from a backup file), CI job `backup-restore-drill` on embedded PostgreSQL 17.
* **Deploy**: release recorded, readiness waited for up to 60 s, deploy fails with logs otherwise.
* **Dependencies**: 6 advisories (postcss via Next, effect and deepmerge-ts via Prisma) fixed with pinned
  overrides; `pnpm audit --prod --audit-level high` in CI.
* **Load test** (`scripts/load-test.mjs`): 3,000 requests at 50 concurrent, no errors, p95 ≤ 75 ms locally;
  30 simultaneous bookings for one slot → exactly 1.
* Docs: DEPLOYMENT (backups, monitoring, load test), SECURITY (hardening checks, what remains),
  TESTING_STRATEGY, ENVIRONMENT_VARIABLES, ROADMAP status, new PILOT_READINESS.md.

### Verification (2026-12-20)
* `pnpm turbo run build typecheck lint test --force`: 33/33 tasks. Unit: api 450, validation 327,
  permissions 12, shared-utils 7, hospital-app 3.
* API e2e: **3,614 / 3,614** in 24 suites (new: security 37, monitoring 9).
* Restore drill: runs in CI (first run on this push). Not run on this Mac (no PostgreSQL client tools).

### Known issues (Phase 9)
* Row-level security not added (API-level isolation is tested on every route instead).
* Load figures are from a laptop; repeat on the real server.
* No penetration test or legal review yet; no claim of regulatory compliance.
* The new deploy and backup commands reach the server only after `setup-server.sh` is run again.

## Phase 8 log (2026-12-20)
### Delivered
* **Hospital dashboard** (`GET /reports/dashboard`): appointments by status and channel, consultations,
  registrations, patients seen, money collected/refunded/invoiced/outstanding, pharmacy sales and stock
  alerts, lab/imaging turnaround (median and average), beds, admissions, discharges, length of stay,
  AI receptionist outcomes, per-department table, day-by-day series; date range and department filter.
  All live queries; nothing estimated. **Staff activity** from the audit log.
* **Hospital settings**: profile and printed-document details (registration number, footer), audited.
  Printed prescriptions, lab reports and invoices now carry them.
* **Support access workflow**: request (platform) → approve/narrow/reject/end (hospital) → time-limited,
  non-clinical access with every use audited; database guard and checks; expiry job; the hospital
  appears in the engineer's app while access lasts. Support grants are filtered to a non-clinical
  allowlist in the permission resolver itself.
* **Platform administration**: overview (usage per hospital, AI cost, message delivery, errors,
  background work — counts only), recent errors, platform accounts (disable/enable, sessions end).
* **Desktop app**: print and **Save as PDF** through a restricted IPC bridge; update check against the
  latest GitHub release (desktop and Android) with a header notice; keyboard shortcuts (Alt+1…9, `/`, `?`).
* Hospital app screens: Dashboard, Hospital settings, Lumio support access, Platform overview,
  Platform accounts, Support access (platform side).

### Verification (2026-12-20)
* `pnpm turbo run build typecheck lint test --force`: 33/33 tasks (new: hospital-app desktop unit tests).
* API e2e: **3,571 / 3,571** in 22 suites (new: admin 67 with a hand-computed fixture day, rbac-phase8 216).
* Browser: dashboard, settings and support access screens as a hospital admin against the local API.

### Known issues (Phase 8)
* Updates are notify-and-download; silent auto-install needs code-signed builds.
* The PDF is the printed screen (Chromium), not a server-generated archived document.
* Platform screens were checked through the API tests, not in the browser (the demo super admin's
  two-factor secret is not available on this machine).

## Phase 7 log (2026-12-20)
### Delivered
* **Outbox relay and background jobs** in the API process on PostgreSQL (`FOR UPDATE SKIP LOCKED`),
  not Redis/BullMQ — ADR-013. Retries with backoff; FAILED rows visible at `GET /platform/jobs`.
* **Notification engine:** 17 patient events, idempotent per event and patient, per-channel deliveries
  with retries (1/5/30/120 min, max 5), templates (hospital → platform → built-in; non-clinical
  placeholders only), preferences with consent, 24-hour appointment and follow-up reminders.
  Email via Resend with idempotency keys. SMS/WhatsApp/calls behind adapters recorded as SKIPPED.
* **Live updates:** Socket.IO at `/api/v1/realtime`, token + live-session check, permission-checked
  hospital topic rooms, patient rooms, disconnect at token expiry and on revoked sessions, and
  `GET /live/events` to recover missed events. Hospital app screens (queue, appointments, consultations,
  lab, radiology, pharmacy, billing, wards) refresh on events; header shows "Online · live".
* **AI receptionist, HMS side:** per-hospital configuration and FAQs, bridge API with 11 validated tools,
  English/Tamil emergency screen, identity and confirmation gates, booking through the unified engine
  (source AI_CALL), transfers, consent-gated transcripts and recordings with retention, analytics.
* **Screens:** hospital app "Patient messages" (delivery log, retry, wording) and "AI receptionist"
  (overview, calls, settings, FAQs); website `/patient/notifications` with preferences and an unread badge.
* nginx WebSocket location; env templates; demo seed adds voice settings (off) and DEMO FAQs.
* Website forms now use `method="post"` so values can never end up in a URL if scripts fail to load.

### Verification (2026-12-20)
* `pnpm turbo run build typecheck lint test --force`: 32/32 tasks.
* API e2e: **3,288 / 3,288** in 20 suites (new: communication 35, voice 49, rbac-phase7 182).
* Browser: reception queue updated live when a walk-in was added through the API; patient portal showed
  the booking notification, unread badge and channel settings.

### Known issues (Phase 7)
* No SMS/WhatsApp/telephony provider and no voice bridge: no real phone call reaches the AI receptionist.
* The emergency phrase screen does not understand negation; it errs towards escalation.
* DND/TRAI scrubbing and calling windows must be built with the telephony adapter.
* Live events are delivered from one API process; several API instances would need a Socket.IO adapter.

## Phase 6 log (2026-12-19)
### Delivered
- **Schema** (`20261219125358_phase6_ipd_nursing`, `20261219130500_phase6_ipd_visit_token`): wards (daily rate),
  beds (status), admissions (`LUM-ADM-…`), bed allocations with a rate snapshot, nursing assignments,
  observations, notes, medication orders, medication administrations and discharge summaries. Visits gain type
  `IPD` (token 0, kept out of the OPD queue and doctor worklist); invoice items gain source `BED`.
- **Database rules:** one open stay per bed and per admission, and a GiST exclusion constraint so two stays of
  one bed can never overlap; one open admission per patient; admission state check; observations, notes and
  dose records are append-only; admissions, bed stays and medication orders are never deleted; a closed bed
  stay, a stopped medication order and a signed discharge summary are frozen.
- **Admissions:** request (doctor, or admission desk naming a doctor) → admit to a free bed (opens the IPD visit)
  → transfer (old bed goes to cleaning) → attending doctor signs the discharge summary and approves → discharge
  (bed released for cleaning, nurse assignments ended, medication stopped, visit completed). Unpaid bills are
  reported at discharge, never blocking it.
- **Nursing:** assign nurses; only the assigned nurse (or audited break-glass) sees and writes the chart;
  observations with range checks; notes and shift handovers; medication chart (MAR) with due/overdue doses,
  given / withheld / missed with reason and staff, as-needed doses; one record per scheduled dose.
- **Billing:** each ended bed stay bills `ceil(hours/24)` days (minimum 1) at the rate copied when the stay began;
  IPD visits carry no OPD consultation fee.
- **Patient side:** `GET /patients/me/admissions` and the website's "My hospital stays" page; the discharge
  summary appears only once signed and released. Admission events are on the patient timeline.
- **Permissions:** new `admission.discharge.approve` (doctor) and `nursing.assign` (nurse, hospital admin);
  receptionist gains `admission.read`/`admission.manage` (admission desk).
- **Hospital app:** Wards & IPD — bed board (mark clean, out of service), admissions list, request/admit/
  transfer/cancel/discharge, nurse assignment, observations, notes, medication chart, discharge summary;
  Wards & beds setup for administrators. Nurses land on the bed board.
- **Demo seed:** a nurse per hospital and DEMO wards (general, private, ICU) with placeholder rates.

### Verification (2026-12-19)
- `ipd.e2e-spec.ts` 73 tests (incl. a concurrent admit race for one bed, database constraint checks, MAR,
  discharge and bed billing); `rbac-phase6.e2e-spec.ts` 351 tests (every IPD route × every hospital role,
  hospital isolation, unauthenticated, patient token). Unit: `bed-days.spec.ts`, `ipd.spec.ts`.
- Full e2e: **3,022/3,022** in 17 suites. `pnpm turbo run build typecheck lint test --force`: 32/32.
- Browser: nurse signed in, saw the bed board with the demo inpatient (LUM-ADM-000001), opened the chart,
  recorded the 20:00 dose; observations and SpO₂ warning colour shown.

### Known issues (Phase 6)
- No printable discharge summary PDF yet (the portal page prints from the browser); PDFs come with Phase 8.
- Medication orders are free text, not linked to the pharmacy catalogue or ward stock issue.
- Bed days are counted per stay; there is no midnight-census billing rule option yet.
- A demo nurse is the in-charge too; there is no separate charge-nurse role.

## Phase 5 log (2026-12-19)
### Delivered
- Migration `20261219074340_phase5_pharmacy_billing`: medicines, suppliers, batches, stock balances,
  append-only stock ledger, goods receipts, transfers, dispensations, billable services, invoices,
  cashier sessions, payments, refunds. CHECKs and triggers listed in DATABASE_DESIGN.md.
- API: catalogue, goods receipt, adjustments, stock/alerts/ledger, reconciliation, approved transfers
  between warehouses and hospitals; pharmacy queue, daily tokens, FEFO preparation with row-locked
  reservations, hand-over, cancel; invoices from real visit charges, services, discounts with approval,
  finalize, idempotent payments and refunds, cashier counters, daily report; `GET billing/patients/:id/visits`.
- Patient portal API: `/patients/me/medicines`, `/patients/me/invoices[/:id]` (`self.billing.read`, new).
  Pharmacy and billing events on the patient timeline (billing events only for staff with `billing.invoice.read`).
- Permissions: `self.billing.read` (patient); hospital admin gets `billing.discount.approve`.
- Hospital app: Pharmacy (incoming prescriptions, tokens, prepare with suggestions, hand over), Inventory
  (stock, medicines, goods received, transfers, ledger, reconciliation), Billing (invoices, payments,
  refunds, print, cash counter, daily report, service prices).
- Website: My medicines and Bills & payments pages; the portal's "coming soon" cards are gone.
- Demo seed: pharmacist, stores in-charge and cashier per hospital; 10 demo medicines with opening stock
  recorded as a real goods receipt; 5 billable services.

### Verification (2026-12-19)
- `pnpm turbo run build typecheck lint test --force`: 32/32 tasks pass.
- Unit: 533 (API 310, validation 210, permissions 10, shared-utils 3).
- E2E: 2,598/2,598 in 15 suites, including `pharmacy-billing` (120) and `rbac-phase5` (624).
- Found and fixed: two pharmacists preparing at the same moment could reserve the same units; reservation
  now takes up to the free quantity under a row lock (test repeated three times).
- Browser, local servers: pharmacist issued token 1, FEFO reserved the earlier-expiring batches, a
  missing medicine was skipped with a note, hand-over reduced stock (Amlodipine A001 100 → 70). Cashier billed
  the visit (₹800 consultation + ₹150 medicines + ₹18 GST = ₹968), part-paid ₹500 by UPI, cash was refused until
  the counter was opened, then the balance was paid in cash.

### Known issues (Phase 5)
- No payment gateway: card, UPI and bank transfers are recorded by reference only, not verified.
- The invoice layout has not been reviewed against GST invoice rules by a tax professional; no GSTIN on invoices yet.
- No purchase orders (goods are received directly against a supplier) and no supplier returns.
- One draft invoice per visit; IPD running bills arrive with Phase 6.
- Demo medicine prices and GST rates are placeholders.

## Phase 4 log (2026-12-19)
### Delivered
* Schema + migration `20261219071146_phase4_diagnostics`: lab catalogue (tests, parameters,
  sex/age reference ranges with critical limits, packages), orders with price snapshots, samples,
  versioned results, append-only verifications, reports, critical alerts; radiology catalogue,
  orders, versioned reports, private attachments. DB triggers freeze verified results and final
  reports and forbid deleting orders (see DATABASE_DESIGN.md).
* API (`apps/api/src/diagnostics`): catalogue, lab workflow (collect → receive → enter → verify →
  release → correct), four-eyes rule (`SELF_VERIFICATION`), critical alerts and acknowledgement,
  radiology scheduling with per-modality slot conflicts and audited urgent overrides, reporting,
  verification, corrections, file upload (type sniffed from contents, SHA-256, size limit) and
  audited downloads; doctor results inbox; patient portal reports; timeline events.
* Private local file storage (`STORAGE_LOCAL_DIR`); server setup creates `/var/lib/lumio-hms/storage`
  and each deploy refreshes the systemd units so the API may write there.
* Hospital app: Laboratory bench (stage tabs, samples, result entry, verify/send back/release,
  corrections, critical alerts, printable report with an "interim" watermark), Radiology desk
  (schedule with staff, priority, start/complete, attachments, report, verify, correct), doctor
  "Results to review" and investigations panel inside the consultation, admin catalogue editors.
* Website: `/patient/reports` with printable lab and scan reports and file downloads.
* Demo seed: catalogue (CBC, FBS, lipid, creatinine, potassium, urine; X-ray, USG, CT, MRI) and
  lab/radiology staff per hospital. **Demo reference ranges are illustrative only.**

### Verification (2026-12-19)
* `pnpm turbo run build typecheck lint test --force`: 32/32 tasks pass. Unit tests 464 (API 277,
  validation 174, permissions 10, shared-utils 3).
* API e2e: **1,854/1,854** in 13 suites, including `diagnostics` (146) and the Phase 4 role ×
  route matrix `rbac-phase4` (533).
* Tests found and fixed: one-letter catalogue codes (e.g. `K`) were rejected; reference ranges kept
  trailing zeros (`0.60–1.10`).
* In the app against local servers: walk-in → doctor orders CBC + FBS (urgent) and a chest X-ray →
  lab collects/receives/enters → verifier sees the low Hb flagged against the female range,
  verifies and releases (LUM-LR-000001) → interim report prints; radiographer starts and completes
  the X-ray.

### Known issues (Phase 4)
* Reference ranges in the demo seed are not clinically validated; each hospital lab must enter its own.
* No PACS/DICOM viewer or modality worklist integration; DICOM files are stored and downloaded only.
* Storage driver is local disk only; the S3-compatible driver is not built. Back up the storage folder.
* Scheduling assumes one machine per modality per hospital (no rooms/equipment model yet).
* Critical-value escalation is an in-app alert plus an outbox event; nothing is sent by SMS or
  phone until Phase 7 notifications exist.
* Lab/radiology billing (and any payment policy) arrives with Phase 5.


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

## Next: Phase 7 — communication & AI voice (planned order)
1. Outbox worker that delivers events to notifications (portal inbox, email via Resend, SMS and WhatsApp
   adapters), with preferences, templates, delivery status, retries and idempotency.
2. Socket.IO with hospital-scoped, permission-checked rooms fed from the outbox.
3. Voice tables and provider-independent adapters (telephony, STT, TTS, LLM) marked "not connected";
   the AI receptionist's backend tools on the unified booking engine; emergency and handover rules; tests.

## How to resume
```bash
corepack enable && pnpm install
pnpm db:local                      # separate terminal
pnpm build && pnpm test && pnpm test:e2e
```
