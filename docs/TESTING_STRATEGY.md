# Lumio HMS — Testing Strategy

## Layers
| Layer | Tool | Location |
|-------|------|----------|
| Unit (pure logic) | Jest | `packages/*/src/**/*.spec.ts`, `apps/api/src/**/*.spec.ts` |
| API integration / e2e | Jest + Supertest against a **real PostgreSQL** | `apps/api/test/*.e2e-spec.ts` |
| Frontend | Vitest + Testing Library | Phase 2+ |
| Browser E2E | Playwright | Phase 2+ |
| Desktop | Playwright for Electron | Phase 8 |

## Database for tests
`apps/api/test/global-setup.ts`:
* If `TEST_DATABASE_URL` is set (CI with Docker `postgres:17`), it is used.
* Otherwise an embedded PostgreSQL 17 starts in a temp directory on a free port.
* `prisma migrate deploy` applies the real migrations, then the reference seed (permissions,
  roles) runs. Every suite builds its own organizations/hospitals/users through factories, so suites
  do not depend on demo data.

Tests never mock Prisma for authorization or isolation behaviour. Those tests must hit the real
database.

## Commands
```bash
corepack pnpm test          # all packages via turbo
corepack pnpm --filter @lumio/api test:e2e
```

## Phase 1 coverage targets
Login (valid/invalid/locked), refresh rotation and reuse detection, expired/revoked session,
logout, password reset, email verification, MFA enrol/verify/login, privileged-MFA restriction,
patient registration (global ID), permission denial, **hospital isolation** (A cannot touch B),
role-escalation prevention, suspended hospital, audit append-only trigger.

Test results per phase are recorded in `PROGRESS.md`.

## Phase 9 hardening tests
| Area | Where | What it proves |
|---|---|---|
| Route inventory | `apps/api/test/security.e2e-spec.ts` | Every route has an access rule; public surface is exactly the approved list |
| HTTP hardening | same | Headers, CORS, 400/413 for bad bodies, no 500 on hostile input, mass assignment ignored |
| Tokens | same | Tampered / `alg: none` / malformed tokens rejected; logout and disable take effect at once |
| Rate limiting | same | Sign-in attempts limited per address |
| Monitoring | `apps/api/test/monitoring.e2e-spec.ts` | 500s are reported scrubbed to the database and to a fake Sentry; 4xx are not; flood limit; job failures; readiness check |
| Scrubbing / Sentry format | `apps/api/src/common/monitoring/monitoring.spec.ts` | Personal data and secrets removed; envelope has no user, request or IP data |
| Access log privacy | `apps/api/src/common/http/request-id.middleware.spec.ts` | No query strings, bodies or tokens in logs |
| Backup → restore | CI job `backup-restore-drill` | A dump restores with identical tables, rows, constraints, triggers, migrations |
| Load | `scripts/load-test.mjs` (manual) | Latency percentiles; 30 simultaneous bookings for one slot → exactly 1 |
| Dependencies | CI `pnpm audit --prod --audit-level high` | No known high/critical advisories |

### Load test result (2026-12-20, MacBook, local API and PostgreSQL 17)
3,000 requests, 50 concurrent, rate limit raised for the test: no errors; p95 between 30 ms (public
directory) and 75 ms (who-am-I), p99 under 100 ms; 1,170 requests/s. Slot race: 30 simultaneous phone
bookings for one slot → 1 booked, 29 refused with 409. A production server will differ; repeat on staging.
