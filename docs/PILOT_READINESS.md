# Pilot readiness checklist

What must be true before Lumio HMS handles real patients at a pilot hospital. "Built" means the code
and automated tests exist in this repository; the other columns are actions for people.

## 1. Software (built and tested)
| Area | State |
|---|---|
| Phases 1–8: patients, appointments (web, phone, walk-in, AI-ready), OPD, lab, radiology, pharmacy, billing, IPD, nursing, notifications, live updates, dashboards, admin, desktop/Android apps | Built; ~4,400 automated tests, all passing |
| Hospital isolation (API checks + PostgreSQL row-level security), permission checks on every route, audit log, support-access workflow | Built and tested |
| Two-factor recovery codes and admin-assisted reset; patient website sessions in HttpOnly cookies | Built and tested |
| Backups, restore drill, monitoring, readiness check, hardened deploy | Built; restore drill runs in CI |

## 2. Server and operations (owner)
- [ ] DNS `hms` → server, `setup-server.sh`, HTTPS (certbot), auto-deploy secrets — docs/DEPLOYMENT.md
- [ ] Back up `/etc/lumio-hms/lumio-hms.env` somewhere safe (losing `FIELD_ENCRYPTION_KEY` disables all two-factor sign-ins)
- [ ] GPG backup key pair; `/etc/lumio-hms/backup.env`; off-site copy of the nightly backups
- [ ] First monthly restore drill on the server, recorded
- [ ] Uptime monitor on `/api/v1/health/ready`; optional Sentry project (`SENTRY_DSN`)
- [ ] Disk encryption / provider encryption at rest confirmed for the server and backup location
- [ ] Load test repeated against the real server (scripts/load-test.mjs) with the hospital's expected volume

## 3. Accounts and data (hospital + owner)
- [ ] Remove demo data, or use a fresh database without `--demo`; create the real organisation and hospitals
- [ ] Real hospital profile, registration number and document footer (Hospital settings)
- [ ] Staff accounts with the right roles; every admin has two-factor sign-in; a second admin per hospital
- [ ] Departments, doctor schedules, fees, lab and imaging catalogues, medicines and opening stock, wards and beds
- [ ] Message templates reviewed; email sending (Resend key + verified domain)

## 4. External services (credentials needed)
| Service | Needed for | State |
|---|---|---|
| Resend | Emails (invites, password reset, notifications) | Adapter built; needs API key |
| MSG91 (DLT templates) + Meta WhatsApp (approved templates) | Text reminders | Adapters built and tested with stand-ins; need accounts and templates |
| Exotel + Sarvam AI + Claude API | AI telephone receptionist, reminder calls | Voice bridge built and tested with stand-ins; needs accounts, flows and **real test calls in English and Tamil** |
| Razorpay | Online payments | Built and tested with a stand-in; needs keys, webhook, and a test payment in test mode |
| S3-compatible bucket | File storage off the server | Built and tested with a stand-in; nightly backup includes it; optional |
| Code-signing (Windows OV/EV, Apple Developer ID, Android keystore) | Warning-free installs, silent updates | Pipeline ready; add the GitHub secrets (docs/DEPLOYMENT.md §Installers) |

## 5. Safety, legal and people
- [ ] Independent penetration test; fix findings
- [ ] Review by a professional for Indian data-protection (DPDP Act) and clinical-records obligations, consent wording, retention periods
- [ ] Clinical review of workflows by the pilot hospital's doctors, nurses, lab and pharmacy leads
- [ ] Staff training and a written fallback (paper) procedure for outages
- [ ] Support contact and escalation path agreed with the hospital
- [ ] Start with one hospital, one or two departments, then widen

## 6. Known limits to accept or fix first
See docs/PROGRESS.md "Known issues" for each phase. The main ones now: offline mode saves only vitals,
nursing notes and doses, in memory (closing the window loses unsent entries; it warns first); passkeys
need a browser on the device; the imaging archive needs the vendor's details; ABDM is built from
NHA's sample code but has never run against the ABDM sandbox and needs ABDM certification before
production; none of the provider connections (Razorpay, MSG91, WhatsApp, Exotel, Sarvam, S3, ABDM,
PACS) has been tried with a real account yet.
