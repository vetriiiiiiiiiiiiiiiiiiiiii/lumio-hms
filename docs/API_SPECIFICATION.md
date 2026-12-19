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

## Endpoints implemented (Phase 1)

### Health
| Method | Path | Access |
|---|---|---|
| GET | `/health` | public (liveness) |
| GET | `/health/ready` | public (database check; 503 when down) |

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

### Other
| Method | Path | Access |
|---|---|---|
| GET | `/roles` | authenticated staff/platform users |
| GET | `/patients/me` | patient (`self.profile.manage`) |

## Planned route groups
`/hospitals/{id}/patients`, `/appointments`, `/visits`, `/consultations`, `/lab`, `/radiology`,
`/prescriptions`, `/pharmacy`, `/inventory`, `/billing`, `/payments`, `/admissions`, `/nursing`,
`/documents`, `/notifications`, `/reports`, `/voice-agent`, `/integrations`. These follow the same
scope and permission model and are added phase by phase.
