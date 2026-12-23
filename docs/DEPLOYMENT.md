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

Lost the demo password? `sudo bash /opt/lumio-hms/infrastructure/deploy/reset-demo-password.sh` gives the
`@lumio.local` hospital staff one new password (safe to hand out at a demonstration) and `superadmin@lumio.local` a separate one
(keep it private), prints both once and signs those accounts out. Real accounts are not touched.

The demonstration role-play is at `/roleplay` (demo logins, no password). `/roleplay#presenter` also shows the presenter's notes.

**Back up `/etc/lumio-hms/lumio-hms.env` somewhere safe.** Losing `FIELD_ENCRYPTION_KEY` disables
all MFA enrolments. To send real emails, set `RESEND_API_KEY` there (and verify the domain in
Resend), then run `systemctl restart lumio-hms-api`.

## 3. Updates
After pulling a version that changes `infrastructure/deploy/*` or `infrastructure/backups/*`, re-run
`setup-server.sh` once: the deploy and backup commands are root-owned copies that pushes cannot change.
Manual: `sudo lumio-hms-deploy` deploys the latest `origin/main`. `sudo lumio-hms-deploy <sha>`
deploys an exact commit that is on main. Each deploy installs dependencies, builds the API and
website, runs `prisma migrate deploy` (forward-only) and the reference seed, restarts both
services and checks health. Deploys are serialized with a lock.

**More than one API process.** Set `API_INSTANCES=2` (or more) in `/etc/lumio-hms/lumio-hms.env` and
deploy. The deploy restarts processes one at a time (ports 4100, 4101, …), waits for each to be healthy,
and rewrites the nginx upstream, so there is no downtime. Live updates and sign-in rate limits are shared
through PostgreSQL. Re-running `setup-server.sh` keeps an existing HTTPS (certbot) nginx site.

**Saved PDF copies.** Each deploy runs `node dist/documents/backfill.js` to save copies of records
finalized before saved documents existed; it is safe to repeat and a failure only prints a warning.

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
Installed apps check for a newer release at start and every 6 hours. Signed desktop builds
download it silently; unsigned builds and Android show "Version X available — download".
Bump `apps/hospital-app/package.json` `version` before tagging so the check compares correctly.

Builds are **unsigned until you add signing secrets**; the release workflow then signs on its own
(GitHub → Settings → Secrets and variables → Actions):

| Platform | Secrets | What you need first |
|---|---|---|
| Windows | `WIN_CSC_LINK` (base64 of the .pfx), `WIN_CSC_KEY_PASSWORD` | An OV or EV code-signing certificate (EV certificates on a USB token or cloud HSM need a cloud signing service instead of a .pfx) |
| macOS | `MAC_CSC_LINK` (base64 of the Developer ID Application .p12), `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Apple Developer Program membership |
| Android | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | A release keystore (`keytool -genkeypair -v -keystore lumio-release.keystore -alias lumio -keyalg RSA -keysize 4096 -validity 10000`). **Keep it forever**: Android only installs updates signed with the same key |

Make the base64 values with `base64 -i file.p12 | pbcopy` (macOS) or `base64 -w0 file.pfx` (Linux).

* **Signed desktop builds update silently**: they download the new version in the background
  (`electron-updater`, reading `latest.yml` / `latest-mac.yml` from the release) and show
  "Version X ready — restart to update". macOS also gets the hardened runtime and notarization.
* **Unsigned builds** (no secrets) behave as before: SmartScreen "More info → Run anyway",
  macOS right-click → Open, and new versions are offered as a download.
* **Switching Android from debug to release signing** changes the signature: devices with the
  prototype APK must uninstall it once before installing the signed one.
* The release notes show which platforms were signed.

## Backups
Backups are encrypted to a GPG public key; keep the private key **off the server** (for example on
two USB keys in different places). Set up once, as root:
```bash
gpg --import /path/to/lumio-backup-public.asc
cat > /etc/lumio-hms/backup.env <<'ENV'
BACKUP_DIR=/var/backups/lumio-hms
BACKUP_GPG_RECIPIENT=backups@lumiodigital.store
RETENTION_DAYS=30
ENV
chmod 600 /etc/lumio-hms/backup.env
sudo bash /opt/lumio-hms/infrastructure/deploy/setup-server.sh   # installs the commands and the nightly schedule
```
* **Nightly** (02:15, `/etc/cron.d/lumio-hms-backup`): `lumio-hms-backup` writes an encrypted database
  dump and an encrypted archive of uploaded files, each with a SHA-256 checksum, and deletes copies
  older than `RETENTION_DAYS`. Log: `/var/log/lumio-hms-backup.log`. **Copy the files off-site** (another
  provider or region) — a backup on the same disk is not a backup.
* **Before every deploy**: the deploy runs the same backup before migrations and stops if it fails.
* **Restore drill — automated**: every push runs the `backup-restore-drill` CI job. It migrates a fresh
  database, loads the demo data, dumps it, restores into an empty database and checks that tables, row
  counts, constraints, triggers and migrations match and that the audit log is still append-only.
* **Restore drill — monthly on the server (mandatory)**: restore last night's file into a scratch database:
  ```bash
  sudo -u postgres createdb lumio_restore_drill
  BACKUP_FILE=/var/backups/lumio-hms/lumio_hms_<stamp>.dump.gpg \
  SCRATCH_DATABASE_URL=postgresql:///lumio_restore_drill?host=/var/run/postgresql \
    sudo -u postgres lumio-hms-restore-drill        # needs the private key, so run it where the key is
  sudo -u postgres dropdb lumio_restore_drill
  ```
  Record the date and result in your operations log. Also test unpacking the files archive.
* **Real restore** (after data loss): stop the services, restore the dump into an empty `lumio_hms`
  (`pg_restore --no-owner -d lumio_hms`), unpack the files archive into `/var/lib/lumio-hms/storage`,
  then run `lumio-hms-deploy` (it applies any newer migrations) and check `/api/v1/health/ready`.

## Monitoring
* **Uptime**: point an external monitor (UptimeRobot, Better Stack…) at
  `https://hms.lumiodigital.store/api/v1/health/ready` every minute. It answers 503 when the database is
  down and `"status": "degraded"` (200) when the background worker has stalled or messages are queuing.
  The body shows the running release, outbox backlog and when each background job last ran — no
  patient data.
* **Errors**: every unexpected error is stored (scrubbed of emails, phone numbers, ID numbers, patient
  and visit IDs, tokens and passwords) and listed under Platform overview → Recent errors. Set
  `SENTRY_DSN` in `/etc/lumio-hms/lumio-hms.env` to also send them to Sentry (same scrubbing; no
  request bodies, URLs with IDs, headers, user details or IP addresses; at most
  `SENTRY_MAX_EVENTS_PER_MINUTE` a minute). Then `systemctl restart lumio-hms-api`.
* **Logs**: `journalctl -u lumio-hms-api -f` — one JSON line per request (method, route, status,
  duration, request id; never query strings or bodies). Quote the request id from an error message to
  find the matching line.
* **Deploys** wait up to 60 s for `/health/ready` and fail with the last log lines if it never passes.

## Load test
`scripts/load-test.mjs` measures response times and runs a slot race (many simultaneous bookings for
one slot must produce exactly one). Run it against local or staging only, with a test receptionist
account and the rate limit raised for the test (`THROTTLE_DEFAULT_PER_MINUTE`), otherwise it measures
the limiter:
```bash
API_URL=http://localhost:4000 LOAD_EMAIL=reception.hosp-a@lumio.local LOAD_PASSWORD=... \
  REQUESTS=3000 CONCURRENCY=50 node scripts/load-test.mjs
```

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

## AI receptionist phone line (voice bridge)
`setup-server.sh` installs the `lumio-hms-voice-bridge` service (port 4200) and the nginx route
`/voice/` (no access log). It starts only once its settings file exists:
1. `sudo cp /opt/lumio-hms/infrastructure/deploy/voice-bridge.env.example /etc/lumio-hms/voice-bridge.env`,
   `sudo chmod 600 /etc/lumio-hms/voice-bridge.env`, fill it in (two `openssl rand -hex 32` values,
   the Claude API key, the Sarvam key).
2. In `/etc/lumio-hms/lumio-hms.env` set the same `VOICE_BRIDGE_TOKEN`, and for reminder calls
   `TELEPHONY_PROVIDER=exotel`, `EXOTEL_*`, `EXOTEL_OUTBOUND_FLOWS`.
3. `sudo systemctl enable --now lumio-hms-voice-bridge` (later deploys restart it).
4. Build the Exotel flows (docs/INTEGRATION_GUIDE.md) and turn the receptionist on per hospital in
   the hospital app (Voice settings: phone number, transfer number).
Check: `curl -s http://127.0.0.1:4200/health`. If your site file was customised, make sure it has
`include /etc/nginx/snippets/lumio-hms-voice-bridge.conf;` inside the HTTPS `server` block (setup adds
it before `location / {`; that step uses GNU sed and has not been run on the real server yet).

## Online payments, SMS, WhatsApp, S3
Add the variables in docs/ENVIRONMENT_VARIABLES.md to `/etc/lumio-hms/lumio-hms.env` and restart
(`sudo systemctl restart 'lumio-hms-api*'`). Razorpay: dashboard → Webhooks →
`https://hms.lumiodigital.store/api/v1/payments/razorpay/webhook` with events `payment.captured`,
`payment.failed`, `order.paid`, and the same secret as `RAZORPAY_WEBHOOK_SECRET`. S3: run
`sudo -u lumio bash -c "set -a; . /etc/lumio-hms/lumio-hms.env; set +a; cd /opt/lumio-hms && corepack pnpm --filter @lumio/api storage:copy-to-s3"`
with the `S3_*` values set, then set `STORAGE_DRIVER=s3` and restart. With `STORAGE_DRIVER=s3`, the nightly
backup first copies the bucket into `STORAGE_LOCAL_DIR` (`storage:mirror-from-s3`, as the `lumio` user)
and archives that folder as before; a failed copy fails the backup. The copy drops files the bucket no
longer has (retention), but refuses to drop more than half of them at once (a wrong bucket or keys).
Keep enough disk for a full copy of the bucket, and bucket versioning is still worth turning on.
