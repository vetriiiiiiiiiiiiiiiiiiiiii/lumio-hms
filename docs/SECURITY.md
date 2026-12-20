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
| Privileged MFA | Roles flagged `requiresMfa` (super admin, org admin, hospital admin) cannot use any endpoint other than MFA enrolment until MFA is enabled (`ENFORCE_PRIVILEGED_MFA`). |
| Account enumeration | `forgot-password` always returns 202. Login errors are generic. |
| Tokens by email | Password-reset/verification tokens are random, stored hashed, single-use, expire (30 min / 24 h). Password reset revokes all sessions. |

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

## 4. Desktop (Phase 8)
`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, content from a private `app://`
origin, navigation and new windows locked to it, all device permissions denied, CSP, no secrets or
DB credentials in the bundle. The preload exposes four calls only — print, save as PDF, check for an
update, open the release page — and the main process answers them only for its own page.
Updates: the app checks the GitHub latest release and offers a download; it does not install code
silently. Silent auto-install (electron-updater) needs code-signed builds and is a pilot task.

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

## 7. Still to do before handling real patient data
* **Independent penetration test** and a review by someone qualified in Indian data-protection and
  clinical-records requirements. Nothing here is a claim of legal compliance.
* Code-signed installers and silent auto-update.
* Patient portal session in HttpOnly cookies instead of browser storage.
* MFA recovery codes and an admin-assisted MFA reset; WebAuthn for privileged users.
* Row-level security in PostgreSQL as defence in depth.
* Off-site backup copies and a key-custody procedure for the backup private key.
