# Lumio HMS — Environment Variables

The API validates all variables at boot (`apps/api/src/common/config/env.ts`) and refuses to start
on invalid values. Copy `.env.example` → `.env` (git-ignored). Production injects variables
through `/etc/lumio-hms/lumio-hms.env` on the server (docs/DEPLOYMENT.md), never through the repository.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | | `development` | `development` \| `test` \| `production` |
| `PORT` | | `4000` | API port |
| `TRUST_PROXY` | | `false` | `true` behind Nginx so client IPs are correct |
| `DATABASE_URL` | ✓ | | PostgreSQL connection string |
| `JWT_ACCESS_SECRET` | ✓ | | ≥ 32 chars. `openssl rand -base64 48` |
| `JWT_MFA_CHALLENGE_SECRET` | ✓ | | ≥ 32 chars, different from the access secret |
| `FIELD_ENCRYPTION_KEY` | ✓ | | 32 bytes base64 (`openssl rand -base64 32`). Encrypts MFA secrets. **Losing it disables all MFA enrolments.** |
| `ACCESS_TOKEN_TTL_SECONDS` | | `900` | 60–3600 |
| `REFRESH_TOKEN_TTL_DAYS` | | `30` | |
| `SESSION_ABSOLUTE_TTL_DAYS` | | `30` | Hard session lifetime |
| `ENFORCE_PRIVILEGED_MFA` | | `true` | Must be `true` in production |
| `LOGIN_MAX_FAILURES` / `LOGIN_LOCK_MINUTES` | | `5` / `15` | Lockout policy |
| `THROTTLE_DEFAULT_PER_MINUTE` | | `300` | Per-IP global rate limit |
| `THROTTLE_AUTH_PER_MINUTE` | | `10` | Per-IP limit on credential endpoints |
| `CORS_ORIGINS` | | empty | Comma-separated allowlist (no `*` in production) |
| `PUBLIC_PORTAL_URL` | ✓ | | Base URL for patient links (https in production) |
| `STAFF_APP_URL` | ✓ | | Base URL for staff links (https in production) |
| `EMAIL_FROM` | ✓ | | Sender, e.g. `Lumio HMS <no-reply@yourdomain>` (domain verified in Resend) |
| `RESEND_API_KEY` | | | Without it, emails are **not sent** and the API logs that explicitly |
| `WORKERS_ENABLED` | | on except tests | Background jobs: outbox relay, notification delivery, reminders, voice retention, socket revocation |
| `OUTBOX_POLL_MS` | | `2000` | How often the outbox relay and delivery loop run |
| `SMS_PROVIDER` / `WHATSAPP_PROVIDER` | | `none` | Only `none` exists; deliveries are recorded as SKIPPED until an adapter is built (INTEGRATION_GUIDE.md) |
| `TELEPHONY_PROVIDER` | | `none` | Telephony for the AI receptionist and reminder calls; only `none` exists |
| `VOICE_BRIDGE_TOKEN` | | | 32+ character shared secret for `/voice/bridge/*`. Unset → those routes answer 503 `VOICE_BRIDGE_NOT_CONFIGURED` |
| `SWAGGER_ENABLED` | | on except production | Expose `/api/docs` |
| `CONSENT_TERMS_VERSION` | | `2026-12` | Version recorded with registration consent |
| `STORAGE_DRIVER` | | `local` | File storage driver. Only `local` exists; an S3-compatible driver is planned and not built |
| `STORAGE_LOCAL_DIR` | prod | `.local/storage` | Private folder for uploaded files (server: `/var/lib/lumio-hms/storage`; back it up) |
| `ATTACHMENT_MAX_MB` | | `25` | Largest accepted upload (1–200 MB) |
| `API_INSTANCES` | | `1` | Server only (read by `deploy.sh`): how many API processes to run on ports 4100, 4101, … behind nginx |
| `REALTIME_ADAPTER` | | `local` | `postgres` shares live updates between API processes (PostgreSQL LISTEN/NOTIFY). Deploys set it to `postgres` |
| `RATE_LIMIT_STORE` | | `memory` | `postgres` shares the sign-in rate limit between API processes. Deploys set it to `postgres` |
| `DICOMWEB_URL` | | | Imaging archive (PACS) DICOMweb base URL, e.g. `https://pacs.example/dicom-web`. Unset = not connected |
| `DICOMWEB_TOKEN` | | | Bearer token for the archive, if it needs one |
| `DICOMWEB_VIEWER_URL` | | | Link to view a study; `{studyUid}` is replaced, e.g. `https://viewer.example/viewer?StudyInstanceUIDs={studyUid}` |
| `SEED_ADMIN_PASSWORD` | dev only | | Password for demo seed users (`pnpm --filter @lumio/db seed:demo`) |
| `ALLOW_DEMO_SEED` | | `false` | Must be `true` for the demo seed to run when `NODE_ENV=production` (prototype only) |
| `TEST_DATABASE_URL` | CI only | | Use an existing PostgreSQL for e2e tests instead of the embedded one |
| `LOCAL_PG_PORT` | | `5433` | Port for `pnpm db:local` |

### Website (`apps/web`, read at build time)
| Variable | Default | Description |
|---|---|---|
| `API_INTERNAL_URL` | `http://127.0.0.1:4000` | Where the website proxies `/api/v1/*` (server: `http://127.0.0.1:4100`) |
| `NEXT_PUBLIC_RELEASES_REPO` | `vetriiiiiiiiiiiiiiiiiiiiii/lumio-hms` | GitHub repo whose latest release hosts the installers |

### Hospital app (`apps/hospital-app`, read at build time)
| Variable | Default | Description |
|---|---|---|
| `VITE_DEFAULT_SERVER` | `https://hms.lumiodigital.store` | Server the desktop/Android app connects to (users can change it on the sign-in screen) |

Reserved for later phases (not read yet): `REDIS_URL`, `S3_ENDPOINT`, `S3_BUCKET`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `SENTRY_DSN`, `SMS_*`, `WHATSAPP_*`, `TELEPHONY_*`,
`STT_*`, `TTS_*`, `LLM_*`, `PAYMENT_*`.
