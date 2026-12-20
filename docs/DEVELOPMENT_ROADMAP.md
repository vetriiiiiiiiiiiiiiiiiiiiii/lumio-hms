# Lumio HMS — Development Roadmap

Each phase ships only when migrations apply cleanly, typecheck/lint pass and its tests pass.
Live status is tracked in [`PROGRESS.md`](PROGRESS.md).

| Phase | Scope | Exit criteria |
|-------|-------|---------------|
| **1 Foundation** | Monorepo, Prisma core schema, NestJS bootstrap, auth (login, refresh rotation, sessions, MFA, reset, verification, lockout), permissions, hospital isolation, audit, org/hospital/department/staff APIs, patient identity + portal sign-up, design tokens | Auth, RBAC and isolation e2e tests green |
| **2 Patients & Appointments** | Patient search, duplicate detection, authorized merge, doctor profiles & schedules, slot engine, slot holds with expiry, web/phone/walk-in/staff booking, reception dashboard API, patient portal (Next.js) foundation, `@lumio/api-client` | Concurrent booking test proves no double booking |
| **3 Clinical (OPD)** | Visits (`LUM-V-`), queue/tokens, consultations, vitals, allergies, history, diagnoses, prescriptions (versioned, finalize permission), follow-ups, referrals, patient timeline | OPD workflow e2e |
| **4 Lab & Radiology** | Catalogues, orders, samples, results, verification, versioned corrections, report release, PDFs, private storage + signed URLs | Only verified reports reachable by patients |
| **5 Pharmacy & Billing** | Medicines, batches, ledger-based inventory, FEFO, reservations, transfers, tokens, dispensing; invoices with price snapshots, idempotent payments, refunds, cashier sessions, reconciliation, gateway verification | Negative-stock, expiry and duplicate-payment tests |
| **6 IPD & Nursing** | Admissions, wards, beds (exclusion constraint), transfers, nursing assignments, observations, MAR, handover, discharge, final billing | Double-allocation test |
| **7 Communication & AI Voice** | Outbox relay (BullMQ), notification engine, Resend/SMS/WhatsApp adapters, Socket.IO, telephony/STT/TTS/LLM adapters, AI receptionist tools, handover, emergency escalation, outbound reminders, analytics | Voice tool tests incl. "never confirm before commit" |
| **8 Admin & Desktop** | Hospital admin, platform admin, support-access workflow UI, analytics from real queries, Electron app, Windows installer, printing, auto-update | Signed installer builds, Electron security tests |
| **9 Hardening & Pilot** | E2E, security testing, RLS, performance, backup/restore drills, monitoring (Sentry), deployment automation, pilot | Release candidate |

**Status (2026-12-20):** the software for phases 1–9 is built and tested, including PostgreSQL
row-level security and a signing-ready release pipeline. Not done from the original plan: signed
installers themselves (need certificates bought by the owner), BullMQ (replaced by a PostgreSQL
outbox, ADR-013), and the pilot itself, which needs the owner and hospital steps in
[`PILOT_READINESS.md`](PILOT_READINESS.md).

## Planned dependency upgrades
* NestJS 11 → 12, Prisma 6 → 7 (driver adapters, `prisma.config.ts`), TypeScript 5.9 → 7:
  evaluate after Phase 3, upgrade one at a time with the full test suite.
