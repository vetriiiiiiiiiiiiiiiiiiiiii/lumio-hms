# Lumio HMS

Multi-hospital Hospital Management System by **Lumio Digital Enterprises**.
One patient identity across hospitals, one backend for the patient portal, hospital desktop app,
admin dashboards and the AI voice receptionist.

**Status: Phase 1 (foundation) complete, plus a prototype website and hospital app.**
Live target: https://hms.lumiodigital.store. See [`docs/PROGRESS.md`](docs/PROGRESS.md) for exactly
what works, what is pending, and the test results.

## Repository
| Path | What |
|---|---|
| `apps/api` | NestJS modular monolith: auth, RBAC, hospital isolation, audit, org/hospital/department/staff, patient identity |
| `prisma` (`@lumio/db`) | PostgreSQL schema, migrations, seed, Prisma client |
| `packages/permissions` | Permission catalogue, system roles, permission resolution (shared by API and clients) |
| `packages/validation` | Zod schemas shared by API and forms |
| `packages/types`, `packages/shared-utils` | Contract types, readable IDs, normalizers |
| `packages/ui` | Design tokens and Tailwind preset |
| `apps/web` | Next.js website: patient/hospital chooser, patient portal, hospital app downloads |
| `apps/hospital-app` | Hospital app: React + Vite, packaged with Electron (.exe, .dmg) and Capacitor (Android .apk) |
| `infrastructure/` | Embedded PostgreSQL for dev/tests, no-Docker server deploy (systemd + nginx), backups |
| `docs/` | Architecture, database, RBAC, API, security, workflows, deployment, roadmap |

Deployment: push to `main` → CI → automatic deploy to the server; tag `v*` → installers
published as a GitHub Release. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Quick start (development)
Requires Node ≥ 22.12. No Docker needed: an embedded PostgreSQL 17 is included.

```bash
corepack enable
pnpm install
pnpm db:local            # terminal 1: local PostgreSQL on 127.0.0.1:5433
```
```bash
cp .env.example .env     # then set DATABASE_URL (password: .local/pg-password) and generate secrets
pnpm db:deploy
pnpm build
pnpm db:seed             # permissions + roles
pnpm dev:api             # http://localhost:4000/api/docs
```

## Quality gates
```bash
pnpm typecheck
pnpm lint
pnpm test                # unit tests
pnpm test:e2e            # API e2e against a throwaway PostgreSQL
```

## Documentation
[Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE_DESIGN.md) ·
[RBAC matrix](docs/RBAC_MATRIX.md) · [API](docs/API_SPECIFICATION.md) ·
[Workflows](docs/WORKFLOW_SPECIFICATION.md) · [Security](docs/SECURITY.md) ·
[Roadmap](docs/DEVELOPMENT_ROADMAP.md) · [Deployment](docs/DEPLOYMENT.md) ·
[Environment](docs/ENVIRONMENT_VARIABLES.md) · [AI voice](docs/AI_VOICE_ARCHITECTURE.md) ·
[Testing](docs/TESTING_STRATEGY.md) · [Integrations](docs/INTEGRATION_GUIDE.md) ·
[Progress](docs/PROGRESS.md)
