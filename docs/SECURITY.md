# Lumio HMS — Security & Privacy

> This document describes engineering controls. It is **not** a statement of legal or regulatory
> compliance (DPDP Act 2023, clinical-records rules, ABDM). That requires professional review.

## 1. Identity & authentication (implemented in Phase 1)
| Control | Implementation |
|---------|----------------|
| Password hashing | Argon2id (`argon2` package), memory 19 MiB, t=2, p=1 (OWASP baseline). Rehash on login when parameters change. |
| Password policy | 12–128 chars; Zod schema shared with clients. |
| Access token | HS256 JWT, 15 min, claims: `sub`, `sid` (session), `typ`. Signed with `JWT_ACCESS_SECRET` (≥ 32 chars, validated at boot). |
| Session check | Every authenticated request loads the session. A revoked or expired session is rejected immediately, even with a valid JWT. |
| Refresh token | 256-bit random opaque token. Only its SHA-256 is stored. It rotates on every use. **Reuse of a rotated token revokes the whole session** (theft detection). |
| Lockout | 5 consecutive failures → account locked for 15 min. Every attempt (success/failure/locked/MFA) is written to `LoginAudit`. |
| Rate limiting | Global throttle + stricter limits on `/auth/login`, `/auth/register`, `/auth/password/*`. |
| MFA | TOTP (RFC 6238, SHA-1, 30 s, 6 digits, ±1 step). The secret is encrypted at rest with AES-256-GCM (`FIELD_ENCRYPTION_KEY`). Login with MFA uses a 5-minute single-purpose challenge token. |
| Privileged MFA | Roles flagged `requiresMfa` (super admin, org admin, hospital admin) cannot use any endpoint other than MFA enrolment until MFA is enabled (`ENFORCE_PRIVILEGED_MFA`, on by default). Set to `false`, enrolment is optional: anyone who enrolled is still asked for a code. Turn it back on before real patient data. |
| Account enumeration | `forgot-password` always returns 202. Login errors are generic. |
| Tokens by email | Password-reset/verification tokens are random, stored hashed, single-use, expire (30 min / 24 h). Password reset revokes all sessions. |

* **Two-factor recovery**: 10 one-time recovery codes (50 bits each, shown once, stored as HMAC-SHA256
  keyed with the field-encryption key; a database trigger stops a used code being reused or
  rewritten). New codes need a current authenticator code. Wrong codes count towards the account
  lock, and failures are cleared only after the second step succeeds (previously a correct password
  reset the counter, allowing unlimited code guesses one sign-in at a time — fixed).
* **Admin-assisted two-factor reset** (`staff.mfa.reset`, hospital admins): only for people whose
  access is limited to that hospital and whose administrative permissions the admin holds; needs a
  reason (how identity was checked), ends all sessions, emails the person, audited. Everyone else
  (multi-hospital, organization or platform accounts) is reset by a Lumio platform admin. Patients
  are never reset this way. Privileged roles must set two-factor up again at the next sign-in.
* **Hospital app in the browser** (`/app`, the same app built with `vite build --mode web`): staff
  sessions work the same way with their own cookie, `lumio_srt`, opted into with
  `X-Lumio-Session: staff-cookie`, so a staff sign-in and a patient sign-in in one browser never read or
  replace each other. Access token in memory only; a page reload refreshes from the cookie.
* **Patient website sessions**: the refresh token is in an HttpOnly, SameSite=Strict, Secure cookie
  scoped to `/api/v1/auth`; the 15-minute access token lives only in page memory; nothing is in browser
  storage. Cookie refresh requires the `X-Lumio-Session: cookie` header (forces a CORS preflight) and
  the website's own Origin. Tabs refresh one at a time (Web Locks) because refresh tokens are
  single-use with theft detection.

## 2. Authorization
* Permissions are granular (`patient.register`, `lab.result.verify` …). Roles are bundles of permissions.
  The source of truth is `@lumio/permissions` → seeded to the DB.
* Effective permissions are computed **per hospital** from: hospital-scoped role assignments,
  organization-scoped role assignments (for hospitals of that organization), platform roles
  (platform permissions only), and active support-access grants.
* Staff management prevents privilege escalation: a user can only assign roles whose permissions
  they hold, and cannot assign platform or organization roles from a hospital context.
* Platform administrators have **no clinical permissions**. Support access (Phase 8):
  * A platform user with `platform.support_access.request` asks a hospital, giving a reason (≥ 10
    characters), the permissions needed and 15–480 minutes.
  * Only permissions in `SUPPORT_GRANTABLE_PERMISSIONS` can be asked for or granted: hospital
    profile, departments, staff list, dashboard figures, audit log, message settings, AI receptionist
    settings and call history. No patient, clinical, diagnostic, pharmacy or billing permission.
    The access check also filters grant rows to that list, so a forged row cannot widen access.
  * A hospital user with `hospital.support_access.approve` approves (optionally narrowing the
    permissions and shortening the time; only permissions they hold themselves), rejects, or ends it
    at any time. Self-approval is refused in the API and by a database check. Support access cannot
    approve support access.
  * Every request made through a grant writes `support_access.used` (route, method) to the hospital's
    audit log. Requests, approvals, rejections and endings are audited too.
  * Grants are never deleted or rewritten (trigger `support_access_grants_guard`); an approved grant
    can only end. Access stops at `expiresAt`; a job marks the row EXPIRED each minute.
* Platform accounts can be disabled by `platform.users.manage` (not your own; the last active super
  admin cannot be disabled). Disabling ends every session at once.
* **Row-level security (defence in depth)**: 49 hospital tables have a PostgreSQL policy. Every
  query of a hospital-scoped request runs with `lumio.hospital_ids` set (transaction-local) to that
  hospital, so even a query that forgets its `hospitalId` filter cannot read or write another
  hospital's rows. Deliberate cross-hospital work widens the scope explicitly (`dbScope.widen`):
  consented records and timeline, inter-hospital stock transfers (organization's hospitals), patient
  merges. Shared by design: allergies (safety), staff and role tables, audit log, outbox,
  notifications, consents, merge requests. The database role must not be a superuser or BYPASSRLS
  (production uses the ordinary owner role with FORCE; `/health/ready` reports
  `rowLevelSecurity: enforced|bypassed` and is `degraded` in production if bypassed). Requests that
  are not hospital-scoped (patient self-service, platform, jobs) are not restricted by RLS.
* Frontend hiding of buttons is cosmetic only. Every endpoint enforces authentication, permission
  and hospital scope on the server.

## 3. Data protection
* TLS terminates at Nginx (HSTS). The API sets helmet headers. CORS uses an explicit allowlist.
* Secrets come from the environment only. Config is validated at boot, and the API refuses to
  start with weak or missing secrets in production.
* Logs are structured JSON with request id, method, route, status and latency. **No bodies, query
  strings, tokens or PHI.** Authorization headers are never logged.
* Errors use a consistent envelope with no stack traces in production.
* Audit log is append-only: a database trigger rejects UPDATE and DELETE on `audit_logs`.
* Documents (Phase 4) go to private object storage and are served only through permission-checked
  endpoints or short-lived signed URLs, with every access logged.
* Encryption at rest: disk/volume encryption on the VPS and storage provider. Field-level AES-GCM
  for high-risk secrets (MFA). Further field encryption is reviewed per module.

## 4. Desktop (Phase 8, signing-ready)
`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, content from a private `app://`
origin, navigation and new windows locked to it, all device permissions denied, CSP, no secrets or
DB credentials in the bundle. The preload exposes four calls only — print, save as PDF, check for an
update, open the release page — and the main process answers them only for its own page.
Updates: signed builds install updates silently through electron-updater (macOS checks the Apple
signature; on Windows the updater checks the new installer has the same publisher). Unsigned builds
only offer a download. The packaged app knows it is signed from `lumioSigned` in its package.json,
set by the release workflow.

## 5. AI voice
The AI uses only allow-listed backend tools with Zod-validated input. It has no database access.
It cannot diagnose or prescribe. Emergencies follow a fixed escalation path. Recording and
transcripts require consent and have retention limits.

## 6. Hardening checks (Phase 9)
* **Route inventory test** (`test/security.e2e-spec.ts`): reads every route from the running app and
  fails if one has no access rule, if the public surface differs from the approved list, if a
  hospital rule sits on a route without `:hospitalId`, or if a self-service route is outside `/patients/me`.
* **HTTP layer**: protective headers, CORS allow-list (unknown origins get no CORS headers, no
  credentials), request ids sanitised, malformed and oversized bodies answered 400/413 (not 500),
  hostile search text and malformed ids never cause a 500, mass-assigned fields ignored.
* **Tokens**: edited, unsigned (`alg: none`) and malformed tokens rejected; a token stops working as soon
  as its session is signed out or the account is disabled.
* **Data minimisation**: responses never contain password hashes, MFA secrets or token hashes; access
  logs never contain query strings, bodies or authorization headers (unit-tested).
* **Error reporting**: messages are scrubbed before they are stored or sent to Sentry (unit-tested on
  emails, phone, Aadhaar-like and card-like numbers, PAN, patient/visit IDs, JWTs, API keys, hashes).
* **Rate limiting**: sign-in attempts are limited per address (tested at a limit of 3/min).
* **Dependencies**: `pnpm audit --prod --audit-level high` runs in CI. Patched versions of postcss,
  effect and deepmerge-ts are pinned through `pnpm.overrides` until Next.js and Prisma ship them.
* **Backups**: encrypted nightly and before each deploy; restore drill in CI on every push.

## 6a. Passkeys, offline mode, exports (2026-12-20)
* **Passkeys** are a second sign-in step next to the authenticator app (not a replacement for the
  password). Adding one needs a current authenticator code. WebAuthn ceremonies run only on the website's
  address (the relying party); link and sign-in routes check the `Origin` header. The hospital app signs
  in by opening a one-time link in the system browser, shows a short matching code, and collects the
  session with a 256-bit secret only it holds; the browser gets no session. User verification is
  required, counters use compare-and-set (cloned keys are refused), failures count towards the account
  lock, and a two-factor reset or turning two-factor off removes the passkeys.
* **Offline mode** keeps read-only copies of screens opened in the session **in memory only** (never on
  disk), drops copies older than 12 hours, clears on sign-out, and never queues changes.
* **FHIR export** is audited (`patient.fhir_exported`). Staff exports need clinical access plus a care
  relationship or an audited emergency reason and contain only that hospital's records; patient exports
  contain only what was released to them.
* **Documents by email (owner's decision, 2026-12-23):** patient emails attach the PDFs. Email is not
  end-to-end encrypted and an address may be mistyped or shared, so review this before real patients;
  `EMAIL_PATIENT_DOCUMENTS=false` returns to portal links only. Only current, released copies of that
  patient are attached, nothing clinical is stored with the message, and each send is audited
  (`document.emailed`). Patients can turn email off in their preferences. The address need not be verified.
* **One email for staff and patient**: adding a patient profile to a staff account needs the current
  password; inviting an existing patient's email as staff keeps their patient profile and emails them.

## 6b. Payments, messaging, voice bridge, offline saving (2026-12-20)
- Online payments trust only the server: Razorpay's HMAC signature (timing-safe) **and** a server
  fetch of the payment; webhooks are refused without a valid signature over the exact body; the key
  secret never leaves the server; paid gateway rows are frozen by a trigger.
- SMS and WhatsApp carry only the safe template placeholders; clinical data cannot reach them.
- The voice bridge holds no database access; it calls only `/voice/bridge/*` with its token. Exotel
  cannot sign requests, so its URLs carry a 32+ character key, compared in constant time; nginx does
  not log `/voice/` (the key is in the query string). Every caller sentence is screened for
  emergencies by the HMS before the model sees it; any failure hands the caller to a person.
- Offline nursing entries stay in memory only and are sent only for the person who made them; the
  server answers a resend only to its author; refusals are shown, never retried silently.

## 6c. ABDM and PACS (2026-12-21)
* Gateway callbacks (`/api/v1/abdm/api/v3/...`) are public routes that require a bearer token signed by the
  ABDM gateway, verified against its JWKS (RS256/384/512, expiry checked, 60 s skew) before anything is stored.
  Unknown key ids trigger at most one key refresh per 30 seconds.
* Records leave only under a stored, GRANTED, unexpired consent that names the patient's ABHA and care
  contexts linked at that hospital, and only for requested dates inside the consent. Each document is
  encrypted for the HIU's key (ECDH Curve25519 + HKDF + AES-GCM); a fresh key pair per transfer.
* HIU push URLs must be https and resolve to public addresses (no private, loopback or link-local ranges);
  redirects are refused. Only the push host is stored.
* Linking codes: 6 digits, Argon2 hash only, 10 minutes, 5 tries counted before checking. Link tokens are
  encrypted with the field key. Inbox bodies (patient details) are cleared once processed.
* Not done: verifying the consent manager's signature on the artefact itself (the gateway's token is verified).
* PACS: bearer or basic credentials, never both; redirects refused so credentials cannot be forwarded.

## 7. Still to do before handling real patient data
* **Independent penetration test** and a review by someone qualified in Indian data-protection and
  clinical-records requirements. Nothing here is a claim of legal compliance.
* Buy the code-signing certificates and add the secrets (the pipeline is ready).
* Off-site backup copies and a key-custody procedure for the backup private key.
