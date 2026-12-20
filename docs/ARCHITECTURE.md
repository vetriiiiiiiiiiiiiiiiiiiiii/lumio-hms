# Lumio HMS — Architecture

Owner: Lumio Digital Enterprises · Status: Phase 1 (foundation) · Last updated: 2026-12-18

## 1. System context

Lumio HMS is a multi-hospital Hospital Management System. One backend serves four clients and one
voice channel:

```
 Patient Web Portal (Next.js) ─┐
 Hospital Admin (Next.js) ─────┤
 Lumio Platform Admin (Next.js)┼──► HTTPS /api/v1 (REST) + Socket.IO ──► Lumio API (NestJS modular monolith)
 Hospital Desktop (Electron) ──┤                                            │
 AI Voice Receptionist ────────┘ (server-side, via approved tools only)     ├── PostgreSQL (source of truth)
                                                                            ├── Outbox relay + jobs (PostgreSQL, SKIP LOCKED)
                                                                            ├── Private S3-compatible storage
                                                                            └── Provider adapters (Resend, SMS,
                                                                                WhatsApp, telephony, STT/TTS, LLM)
```

No client ever talks to the database, object storage or a provider directly. Every client is an
untrusted caller of the authenticated API.

## 2. Architecture decisions (ADRs)

| # | Decision | Reason |
|---|----------|--------|
| ADR-001 | **Modular monolith** (NestJS), one deployable API | One team, transactional consistency across clinical/financial modules. Modules talk through services, not through each other's tables, so they can be separated later. |
| ADR-002 | **PostgreSQL + Prisma**, UUID primary keys, readable business IDs from DB sequences | Strong constraints, transactions, row locking. Sequences make `LUM-P-000001` style IDs unique under concurrency. |
| ADR-003 | **pnpm workspaces + Turborepo**, CommonJS TypeScript packages built to `dist/` | Shared permissions/validation/types between API and clients; deterministic build order. |
| ADR-004 | **Pinned, proven majors**: NestJS 11, Prisma 6, TypeScript 5.9, Jest 30, Zod 4 | Newer majors (Nest 12, Prisma 7/8 RC, TS 7) exist at the time of writing. We chose the most-deployed stable lines for a clinical product. Upgrades are tracked in `DEVELOPMENT_ROADMAP.md`. |
| ADR-005 | **Short-lived JWT access tokens + opaque rotating refresh tokens** stored hashed, with reuse detection | Immediate revocation (session checked on every request), stolen refresh-token replay kills the session. |
| ADR-006 | **Permission-based authorization, resolved per hospital** | Role names are bundles of granular permissions. A user's permissions are computed *for the hospital in the request*, so Hospital A rights never leak to Hospital B. |
| ADR-007 | **Platform administrators hold no clinical permissions** | Support access to a hospital is a separate, time-boxed, hospital-approved, audited grant (`SupportAccessGrant`). |
| ADR-008 | **Append-only audit log enforced in the database** (trigger rejects UPDATE/DELETE) | Audit integrity does not depend on application code being correct. |
| ADR-009 | **Transactional outbox** for events/notifications | Domain change and event are committed atomically; a relay publishes to notifications and Socket.IO. Realtime is never the source of truth. |
| ADR-010 | **Zod schemas as the single validation source**, exposed to Swagger through `z.toJSONSchema` | Same schema validates the API and client forms. |
| ADR-011 | **Embedded PostgreSQL for local dev/tests when Docker is absent** | The dev machine has no Docker. Tests boot a throwaway PostgreSQL 17 automatically; CI/production use the Docker image. |
| ADR-013 | **Background jobs on PostgreSQL instead of Redis/BullMQ (Phase 7)** | The deployment is one VPS without Docker. The outbox relay, notification delivery, reminders and retention run in-process and claim work with `FOR UPDATE SKIP LOCKED`, so several API instances can run them safely and nothing extra must be operated. Redis/BullMQ can replace the claim loop later without changing the outbox or notification tables. |
| ADR-014 | **AI receptionist split: HMS tools vs. voice bridge (Phase 7)** | Audio streaming, speech and the language model run in a separate bridge that calls validated, logged HMS tools with a shared secret. The HMS never runs model output against the database, and can be fully tested without providers. |
| ADR-012 | **Provider adapters behind interfaces** (email, SMS, WhatsApp, telephony, STT, TTS, LLM, payments) | No vendor lock-in; missing credentials produce an explicit "not configured" state, never fake success. |

## 3. Monorepo layout

```
apps/
  api/                NestJS modular monolith (Phase 1: implemented)
  patient-portal/     Next.js (Phase 2)
  hospital-admin/     Next.js (Phase 8)
  platform-admin/     Next.js (Phase 8)
  desktop/            Electron + React (Phase 8; renderer screens built from Phase 2)
packages/
  config/             Shared tsconfig presets
  permissions/        Permission catalogue, system roles, resolution logic (shared API + clients)
  validation/         Zod schemas shared by API and forms
  types/              Shared API contract types
  shared-utils/       Readable ID formatting, crypto-free helpers
  ui/                 Design tokens + Tailwind preset (components added with the first frontend)
  api-client/         Typed API client (Phase 2)
prisma/               @lumio/db — schema.prisma, migrations, seed, exported PrismaClient
infrastructure/       deploy (systemd + nginx, no Docker), backups, local-postgres tooling
docs/                 All specifications (this folder)
```

## 4. API module map (`apps/api/src`)

| Module | Phase | Responsibility |
|--------|-------|----------------|
| `common/` | 1 | Config, Prisma service, guards, decorators, Zod pipe, error filter, request context, crypto |
| `auth/` | 1 | Login, refresh rotation, logout, sessions, MFA (TOTP), password reset, email verification, patient sign-up, lockout |
| `audit/` | 1 | Append-only audit writer and hospital-scoped audit query |
| `organizations/` | 1 | Organization CRUD (platform) |
| `hospitals/` | 1 | Hospital registry, activation/suspension, user's accessible hospitals |
| `departments/` | 1 | Hospital-scoped departments |
| `staff/` | 1 | Staff onboarding, hospital access, role assignment with escalation protection |
| `patients/` | 1 (identity), 2 (full) | Global patient identity, portal self-profile; search/duplicates/merge in Phase 2 |
| `notifications/` | 1 (email adapter), 7 (engine) | Provider adapters, outbox relay |
| `health/` | 1 | Liveness/readiness |
| appointments, visits, clinical-records, laboratory, radiology, pharmacy, inventory, billing, payments, admissions, nursing, documents, reports, voice-agent, integrations | 2–8 | See `DEVELOPMENT_ROADMAP.md` |

## 5. Request pipeline

```
HTTP ─► helmet/CORS ─► request-id ─► throttler ─► JwtAuthGuard (verify token + live session)
     ─► MfaGuard (privileged users must finish MFA enrolment)
     ─► PermissionsGuard (resolves hospital scope + effective permissions)
     ─► ZodValidationPipe ─► controller ─► service (hospitalId always taken from verified scope)
     ─► Prisma transaction ─► AuditService (same transaction where it must be atomic)
     ─► HttpExceptionFilter (consistent error envelope, no stack traces or PHI)
```

### Hospital scope resolution
* Hospital-scoped routes are under `/api/v1/hospitals/:hospitalId/...`.
* The guard loads the hospital and the caller's assignments. It refuses the request unless:
  the hospital is ACTIVE (platform roles may read suspended hospitals), the user has an ACTIVE
  `UserHospitalAccess` for it (or an org-scoped role in the hospital's organization, or an active
  `SupportAccessGrant`), and the effective permission set for *that hospital* contains every
  required permission.
* Services receive the verified `hospitalId` from the request scope. They never read a hospital ID
  from the request body.

## 6. Data ownership rules
* Patient identity (`Patient`) is organization-wide; clinical and operational records carry
  `hospitalId`.
* Cross-hospital clinical access requires a permission + purpose + (where configured) consent,
  and is audited. Phase 1 makes no cross-hospital clinical data available.
* Finalized clinical and financial records are never hard-deleted or overwritten. Corrections are
  new versions.

## 7. Realtime (Phase 7)
Socket.IO at path `/api/v1/realtime` (websocket transport, same origin allowlist as REST), JWT
handshake checked against the live session, rooms `h:{hospitalId}:{topic}` joined only after the same
permission resolution as REST, and `p:{patientId}` for a patient's own notification pings. Messages
carry ids only. Events are emitted by the outbox relay after commit. Clients
re-query REST on reconnect.

## 8. Known limitations (Phase 1)
* No frontend app yet. The shared UI package contains tokens and a Tailwind preset only.
* Background jobs use PostgreSQL (ADR-013), not Redis/BullMQ.
* Email: a Resend adapter is implemented. Without `RESEND_API_KEY` the API logs that the email
  was **not sent** and does not claim delivery.
* PostgreSQL Row-Level Security is not enabled. Isolation is enforced in the API layer and covered
  by tests, and PostgreSQL row-level security enforces it again in the database (defence in depth).
