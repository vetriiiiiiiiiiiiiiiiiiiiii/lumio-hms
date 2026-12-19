# Lumio HMS — Deployment

> Status: the deployment files exist but are **unverified**. The Phase 1 dev machine has no
> Docker, so the image and compose stack have not been built yet. They are verified and
> automated in Phase 9.

## Target topology (single Ubuntu VPS, pilot)
Nginx (TLS, HSTS, rate limit) → API container → PostgreSQL 17 + Redis 7 on a private Docker
network. Neither database is exposed. Object storage is an external S3-compatible bucket (Phase 4).

## First deployment
1. Ubuntu 24.04 LTS, unattended security upgrades, UFW allowing 22/80/443 only, SSH keys only.
2. Install Docker Engine + Compose plugin. Obtain certificates with certbot into `/etc/letsencrypt`.
3. Clone the repository to `/opt/lumio-hms` and create `.env` from `.env.example` with production
   values, plus `POSTGRES_PASSWORD` and `REDIS_PASSWORD`. Generate fresh secrets on the server.
4. Edit `infrastructure/nginx/lumio-hms.conf` (server_name, certificate paths).
5. `docker compose up -d --build`. The `migrate` service runs `prisma migrate deploy` before the API starts.
6. Seed reference data once: `docker compose run --rm api node node_modules/@lumio/db/dist/seed/run.js`
   (permissions and roles only; the demo seed refuses to run in production).
7. Create the first platform administrator with a one-off administrative script (Phase 8 adds a CLI).
   That user must enrol MFA at first sign-in.
8. Check `https://<host>/api/v1/health/ready`.

## Updates
`git pull && docker compose up -d --build`. Migrations run automatically and are forward-only.
Every migration must be reviewed for locking impact before a production deploy.

## Backups
* `infrastructure/backups/pg-backup.sh`: nightly `pg_dump` (custom format), GPG-encrypted to an
  offline key, with checksum and 30-day retention. Copy the files off-site (second region/provider).
* **Restore drill** (monthly, mandatory): restore the latest dump into a scratch instance, run
  `prisma migrate status` and the smoke checks, then record the result.
* Phase 9 adds WAL archiving for point-in-time recovery.

## Local development
```bash
corepack enable                          # provides pnpm 10
pnpm install
pnpm db:local                            # embedded PostgreSQL 17 on :5433 (keep running)
cp .env.example .env                     # fill DATABASE_URL (password in .local/pg-password) and secrets
pnpm db:deploy && pnpm --filter @lumio/db build && pnpm db:seed
pnpm --filter @lumio/db seed:demo        # optional: demo org, 2 hospitals, admins (needs SEED_ADMIN_PASSWORD)
pnpm dev:api                             # http://localhost:4000/api/docs
```
