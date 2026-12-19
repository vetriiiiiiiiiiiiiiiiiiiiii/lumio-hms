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
* Platform administrators have **no clinical permissions**. Support access is a time-boxed,
  hospital-approved, audited grant (model in Phase 1; approval workflow UI in Phase 8).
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
`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a narrow typed preload bridge,
IPC allowlist, no secrets or DB credentials in the bundle, CSP, signed auto-updates.

## 5. AI voice
The AI uses only allow-listed backend tools with Zod-validated input. It has no database access.
It cannot diagnose or prescribe. Emergencies follow a fixed escalation path. Recording and
transcripts require consent and have retention limits.

## 6. Pending security work
RLS as defence in depth, Sentry with PHI scrubbing, backup encryption and restore drills, pen-test,
dependency scanning in CI, MFA recovery codes, WebAuthn for privileged users.
