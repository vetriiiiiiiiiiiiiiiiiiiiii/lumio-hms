# Lumio HMS — notes for Claude Code sessions

* Start by reading `docs/PROGRESS.md` (current phase, known issues, next steps). Update it at
  the end of each session with what changed and the test results.
* Package manager: pnpm via corepack (`corepack enable`). Monorepo tasks run through turbo
  (`pnpm build | typecheck | lint | test | test:e2e`).
* No Docker (dev machine or server). Deploy: `infrastructure/deploy` + docs/DEPLOYMENT.md; push to main auto-deploys after CI.
* No Docker on the original dev machine. `pnpm db:local` runs an embedded PostgreSQL 17 on :5433.
  E2E tests start their own throwaway PostgreSQL unless `TEST_DATABASE_URL` is set.
* Permissions live in `packages/permissions` (source of truth). After changing roles or
  permissions: rebuild, run `pnpm db:seed`, and run `pnpm docs:rbac`.
* Every API route must declare an access rule (`@HospitalAccess`, `@PlatformAccess`,
  `@SelfAccess`, `@Authenticated` or `@Public`). The guard fails closed. Hospital-scoped routes
  live under `/hospitals/:hospitalId/...`, and services take `hospitalId` from the verified
  scope, never from the body.
* Sensitive writes call `AuditService.record(entry, tx)` inside the same transaction.
* Schema changes: edit `prisma/schema.prisma` → `pnpm db:migrate` (creates a migration). Put
  constraints Prisma cannot express in the migration SQL and document them in
  `docs/DATABASE_DESIGN.md`.
* Do not mark a module complete without e2e tests against the real database.
