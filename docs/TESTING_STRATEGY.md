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
