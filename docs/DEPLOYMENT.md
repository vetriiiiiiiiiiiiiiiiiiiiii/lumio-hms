# Lumio HMS — Deployment

Prototype target: **https://hms.lumiodigital.store** on the existing Ubuntu VPS (88.222.241.193)
that already serves lumiodigital.store with nginx. **No Docker.** Node.js 22, a native
PostgreSQL 17, two systemd services, and one extra nginx site. The existing site is not touched.

```
browser / desktop app / Android app
        │ HTTPS
      nginx  hms.lumiodigital.store
        ├── /api/*  → 127.0.0.1:4100  lumio-hms-api   (NestJS)
        └── /*      → 127.0.0.1:3100  lumio-hms-web   (Next.js: chooser, patient portal, downloads)
                          PostgreSQL 17 on 127.0.0.1:5432 (database lumio_hms, role lumio)
```

Files: `infrastructure/deploy/` (setup, deploy, demo seed, systemd units, nginx site, env template).

## 1. DNS (Hostinger)
Add an **A record**: name `hms`, value `88.222.241.193`, TTL 300. Check with
`dig +short hms.lumiodigital.store`.

## 2. First-time server setup (as root)
```bash
git clone https://github.com/vetriiiiiiiiiiiiiiiiiiiiii/lumio-hms.git /opt/lumio-hms
sudo bash /opt/lumio-hms/infrastructure/deploy/setup-server.sh
certbot --nginx -d hms.lumiodigital.store
sudo bash /opt/lumio-hms/infrastructure/deploy/seed-demo.sh     # prototype demo accounts (prints password once)
curl -s https://hms.lumiodigital.store/api/v1/health/ready
```
`setup-server.sh` installs Node 22 and PostgreSQL 17 if missing. It creates the `lumio` system user
and database, and writes `/etc/lumio-hms/lumio-hms.env` with generated secrets (mode 640, kept on
later runs). It then installs the services, `/usr/local/sbin/lumio-hms-deploy` and the nginx site,
and runs the first deploy. It stops if ports 3100 or 4100 are already taken.

**Back up `/etc/lumio-hms/lumio-hms.env` somewhere safe.** Losing `FIELD_ENCRYPTION_KEY` disables
all MFA enrolments. To send real emails, set `RESEND_API_KEY` there (and verify the domain in
Resend), then run `systemctl restart lumio-hms-api`.

## 3. Updates
Manual: `sudo lumio-hms-deploy` deploys the latest `origin/main`. `sudo lumio-hms-deploy <sha>`
deploys an exact commit that is on main. Each deploy installs dependencies, builds the API and
website, runs `prisma migrate deploy` (forward-only) and the reference seed, restarts both
services and checks health. Deploys are serialized with a lock.

### Automatic deployment on every push to `main`
`.github/workflows/deploy.yml` runs after **CI passes** on a push to main. It SSHes to the server
as a restricted `deploy` user, and that user's key can only run `deploy <commit sha>`. The server
then checks that the commit is on `origin/main` and builds it. Until the secrets below exist, the
workflow skips with a notice.

One-time setup:
1. On your computer: `ssh-keygen -t ed25519 -N '' -C github-deploy -f lumio_deploy`
2. On the server (as root):
   `sudo bash /opt/lumio-hms/infrastructure/deploy/setup-deploy-key.sh "$(cat lumio_deploy.pub)"`.
   Paste the public key line. The script prints the server's host key line.
3. GitHub → repository → Settings → Secrets and variables → Actions → New repository secret:
   * `DEPLOY_HOST` = `88.222.241.193`
   * `DEPLOY_SSH_KEY` = the contents of the private key file `lumio_deploy`
   * `DEPLOY_KNOWN_HOSTS` = the host key line printed in step 2
4. Delete the local private key file. Re-run any "Deploy" workflow from the Actions tab to test.

If SSH on the server listens on a port other than 22, add `-p <port>` to the ssh command in
`deploy.yml`. Changes to `infrastructure/deploy/deploy.sh` reach the root-owned copy only when
`setup-server.sh` or `setup-deploy-key.sh` is re-run. That is deliberate: a push alone cannot
change what runs as root.

## 4. Installers (download page)
`.github/workflows/release.yml` builds `Lumio-HMS-Setup.exe` (Windows x64 NSIS),
`Lumio-HMS.dmg` (macOS universal) and `Lumio-HMS.apk` (Android, debug-signed). It attaches them
to a GitHub Release, and the website links to `releases/latest/download/<file>`.
Publish a new version:
```bash
git tag v0.2.1 && git push origin v0.2.1     # or run "Release hospital app" from the Actions tab
```
Installed apps check for a newer release at start and every 6 hours and show
"Version X available — download" in the header (desktop: the release page; Android: the APK).
Bump `apps/hospital-app/package.json` `version` before tagging so the check compares correctly.

Prototype builds are **not code-signed**:
* **Windows:** SmartScreen asks you to click "More info → Run anyway".
* **macOS:** on first launch, right-click → Open (or System Settings → Privacy & Security → Open Anyway).
* **Android:** allow installing from the browser.

For a pilot you need:
* Windows: an EV/OV code-signing certificate.
* macOS: an Apple Developer ID plus notarization (`CSC_LINK`, `APPLE_ID`... secrets).
* Android: a release keystore.

## Backups
* `infrastructure/backups/pg-backup.sh` (run as root from cron): `pg_dump` in custom format,
  GPG-encrypted to an offline key, with a checksum and 30-day retention. Copy the files off-site.
* **Restore drill** (monthly, mandatory): restore into a scratch database, run
  `prisma migrate status` and the smoke checks, then record the result.

## Local development
```bash
corepack enable                          # provides pnpm 10
pnpm install
pnpm db:local                            # embedded PostgreSQL 17 on :5433 (keep running)
cp .env.example .env                     # fill DATABASE_URL (password in .local/pg-password) and secrets
pnpm db:deploy && pnpm --filter @lumio/db build && pnpm db:seed
pnpm --filter @lumio/db seed:demo        # optional demo org, 2 hospitals, admins (needs SEED_ADMIN_PASSWORD)
pnpm dev:api                             # http://localhost:4000/api/docs
pnpm --filter @lumio/web dev             # http://localhost:3000
pnpm --filter @lumio/hospital-app dev    # Vite on :5173; or `build` then `pnpm exec electron .`
```

## Uploaded files
Radiology images and other uploads are stored privately in `/var/lib/lumio-hms/storage` (created by
`setup-server.sh` and each deploy; owned by the `lumio` user, mode 700). They are not in the database:
back this folder up together with the nightly database backup, e.g. `tar -czf` it to the same
encrypted backup location.
