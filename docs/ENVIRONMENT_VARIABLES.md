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
| `ENFORCE_PRIVILEGED_MFA` | | `true` | `false` lets administrators sign in without setting up two-factor (prototype only; the API logs a warning). Must be `true` before real patient data |
| `LOGIN_MAX_FAILURES` / `LOGIN_LOCK_MINUTES` | | `5` / `15` | Lockout policy |
| `THROTTLE_DEFAULT_PER_MINUTE` | | `300` | Per-IP global rate limit |
| `THROTTLE_AUTH_PER_MINUTE` | | `10` | Per-IP limit on credential endpoints |
| `CORS_ORIGINS` | | empty | Comma-separated allowlist (no `*` in production) |
| `PUBLIC_PORTAL_URL` | ✓ | | Base URL for patient links (https in production) |
| `STAFF_APP_URL` | ✓ | | Base URL for staff links (https in production) |
| `EMAIL_FROM` | ✓ | | Sender, e.g. `Lumio HMS <no-reply@yourdomain>` (domain verified in Resend) |
| `RESEND_API_KEY` | | | Without it, emails are **not sent** and the API logs that explicitly |
| `EMAIL_PATIENT_DOCUMENTS` | | `true` | Patient emails carry the documents themselves as PDF attachments (prescription, visit summary, lab and scan reports, bill, receipt, discharge summary) plus test and medicine names. `false`: emails only link to the portal |
| `WORKERS_ENABLED` | | on except tests | Background jobs: outbox relay, notification delivery, reminders, voice retention, socket revocation |
| `OUTBOX_POLL_MS` | | `2000` | How often the outbox relay and delivery loop run |
| `SMS_PROVIDER` | | `none` | `msg91` sends SMS through MSG91 (needs `MSG91_AUTH_KEY` and DLT templates set per message type) |
| `MSG91_AUTH_KEY` | if msg91 | | MSG91 auth key |
| `MSG91_API_URL` | | `https://control.msg91.com` | Override for tests |
| `WHATSAPP_PROVIDER` | | `none` | `meta` sends through Meta's WhatsApp Cloud API (approved templates set per message type) |
| `WHATSAPP_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` | if meta | | Permanent System User token and the business number's id |
| `WHATSAPP_API_URL` | | `https://graph.facebook.com/v21.0` | Override for tests |
| `TELEPHONY_PROVIDER` | | `none` | `exotel` turns on reminder calls through Exotel and marks the phone line connected |
| `EXOTEL_ACCOUNT_SID` / `EXOTEL_API_KEY` / `EXOTEL_API_TOKEN` | if exotel | | Exotel account credentials |
| `EXOTEL_API_URL` | | `https://api.exotel.com` | `https://api.in.exotel.com` for the Mumbai cluster |
| `EXOTEL_OUTBOUND_FLOWS` | | | Reminder-call flow per hospital: `<hospitalId>=<flow app id>,…` |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | | | Razorpay keys. Unset = online payment not offered (counter payments work) |
| `RAZORPAY_WEBHOOK_SECRET` | | | Secret of the webhook set in the Razorpay dashboard; webhooks are refused without it |
| `RAZORPAY_API_URL` | | `https://api.razorpay.com` | Override for tests |
| `VOICE_BRIDGE_TOKEN` | | | 32+ character shared secret for `/voice/bridge/*`. Unset → those routes answer 503 `VOICE_BRIDGE_NOT_CONFIGURED` |
| `SWAGGER_ENABLED` | | on except production | Expose `/api/docs` |
| `CONSENT_TERMS_VERSION` | | `2026-12` | Version recorded with registration consent |
| `STORAGE_DRIVER` | | `local` | `local` (server disk) or `s3` (any S3-compatible bucket). Move existing files with `pnpm --filter @lumio/api storage:copy-to-s3` |
| `S3_ENDPOINT` | | | Endpoint for non-AWS services (R2, MinIO, Spaces); unset for AWS |
| `S3_REGION` | | `auto` | Bucket region |
| `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | if s3 | | Private bucket and keys |
| `S3_FORCE_PATH_STYLE` | | `false` | `true` for MinIO and some providers |
| `S3_SERVER_SIDE_ENCRYPTION` | | `true` | Ask the bucket to encrypt each object (AES256) |
| `STORAGE_LOCAL_DIR` | prod | `.local/storage` | Private folder for uploaded files (server: `/var/lib/lumio-hms/storage`; back it up) |
| `ATTACHMENT_MAX_MB` | | `25` | Largest accepted upload (1–200 MB) |
| `API_INSTANCES` | | `1` | Server only (read by `deploy.sh`): how many API processes to run on ports 4100, 4101, … behind nginx |
| `REALTIME_ADAPTER` | | `local` | `postgres` shares live updates between API processes (PostgreSQL LISTEN/NOTIFY). Deploys set it to `postgres` |
| `RATE_LIMIT_STORE` | | `memory` | `postgres` shares the sign-in rate limit between API processes. Deploys set it to `postgres` |
| `DICOMWEB_URL` | | | Imaging archive (PACS) DICOMweb base URL, e.g. `https://pacs.example/dicom-web`. Unset = not connected |
| `DICOMWEB_TOKEN` | | | Bearer token for the archive, if it needs one |
| `DICOMWEB_VIEWER_URL` | | | Link to view a study; `{studyUid}`, `{accession}` and `{patientId}` are replaced, e.g. `https://viewer.example/viewer?StudyInstanceUIDs={studyUid}` |
| `DICOMWEB_USERNAME`, `DICOMWEB_PASSWORD` | | | HTTP basic credentials for the archive, instead of `DICOMWEB_TOKEN` (not both) |
| `ABDM_GATEWAY_URL` | | | ABDM gateway base: `https://dev.abdm.gov.in/api/hiecm` (sandbox) or `https://apis.abdm.gov.in/api/hiecm`. Unset = ABDM not connected |
| `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET` | with `ABDM_GATEWAY_URL` | | Client credentials from ABDM |
| `ABDM_CM_ID` | | `sbx` | `X-CM-ID`: `sbx` in the sandbox, `abdm` in production |
| `ABDM_GATEWAY_JWKS_URL` | with `ABDM_GATEWAY_URL` | | Where the gateway publishes the keys it signs its calls with. Calls into Lumio are refused without it |
| `ABDM_OTP_SMS_TEMPLATE_ID` | | | DLT-approved SMS template for the ABDM linking code (one variable: the code). Needs `SMS_PROVIDER=msg91` |
| `ABDM_ALLOW_INSECURE_PUSH` | | `false` | Tests only: allows http and private addresses as an HIU push URL. Refused in production |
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

### Voice bridge (`apps/voice-bridge`, server file `/etc/lumio-hms/voice-bridge.env`)
| Variable | Required | Default | Description |
|---|---|---|---|
| `HMS_API_URL` | ✓ | | e.g. `http://127.0.0.1:4100/api/v1` |
| `VOICE_BRIDGE_TOKEN` | ✓ | | Same value as the API's |
| `BRIDGE_STREAM_KEY` | ✓ | | 32+ characters; goes in the Exotel flow URLs as `?key=` |
| `ANTHROPIC_API_KEY` | ✓ (server) | | Claude API key |
| `ANTHROPIC_MODEL` | | `claude-opus-5-5` | |
| `SPEECH_PROVIDER` | | `sarvam` | Speech recognition and synthesis |
| `SARVAM_API_KEY` | ✓ | | Sarvam AI key; `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER`, `SARVAM_API_URL` optional |
| `SILENCE_PROMPT_SECONDS` / `SILENCE_PROMPTS_BEFORE_HANGUP` | | `8` / `2` | "Are you still there?" timing |
| `MAX_TOOL_ROUNDS` | | `6` | Model steps per caller sentence before handing over |
| `COST_USD_INR` | for costs | | Rupees per US dollar, to convert Claude's prices |
| `COST_CLAUDE_INPUT_USD_PER_MTOK` / `_OUTPUT_` / `_CACHE_READ_` / `_CACHE_WRITE_` | | `4` / `20` / `0.2` / `5` | Claude prices in US$ per million tokens (list prices of `claude-opus-5-5`; change if yours differ) |
| `COST_STT_PAISE_PER_MINUTE` | for costs | | Speech recognition price, paise per minute of caller audio |
| `COST_TTS_PAISE_PER_10K_CHARS` | for costs | | Speech synthesis price, paise per 10,000 characters |
| `COST_TELEPHONY_PAISE_PER_MINUTE` | for costs | | Phone line price, paise per started minute |
| `PORT` / `HOST` | | `4100` / `127.0.0.1` | The server unit sets port 4200 |

A call's cost is sent to the dashboard only when every `COST_*` price is set; otherwise it shows no cost
rather than a partial one.

Reserved (not read yet): `REDIS_URL`.
