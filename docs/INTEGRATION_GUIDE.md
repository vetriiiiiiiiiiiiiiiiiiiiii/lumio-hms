# Lumio HMS — Integration Guide

Every external system sits behind an adapter interface in `apps/api/src/integrations` (or the
owning module). An adapter without credentials reports `configured: false`. It never simulates
success.

| Integration | Interface | Status | Required configuration |
|-------------|-----------|--------|------------------------|
| Transactional email | `EmailProvider` | ✅ Resend adapter implemented (Phase 1) | `RESEND_API_KEY`, `EMAIL_FROM` |
| SMS | `Msg91SmsProvider` (`notifications/providers.ts`) | ✅ Built, tested against a stand-in MSG91; 🔌 not tried with a real account | `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, DLT entity + templates; set each message type's MSG91 template id in Messages → templates |
| WhatsApp | `MetaWhatsAppProvider` | ✅ Built, tested against a stand-in Cloud API; 🔌 not tried with a real number | `WHATSAPP_PROVIDER=meta`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, Meta-approved templates set per message type |
| Outbound reminder calls | `ExotelVoiceProvider` | ✅ Built, tested against a stand-in Exotel; 🔌 not tried on a real line | `TELEPHONY_PROVIDER=exotel`, `EXOTEL_*`, an outbound flow per hospital (`EXOTEL_OUTBOUND_FLOWS`) |
| AI receptionist (inbound) | `apps/voice-bridge` → `/voice/bridge/*` | ✅ Bridge built: Exotel stream, Sarvam speech, Claude; tested with stand-ins; 🔌 not tried on a real phone line | Exotel account + ExoPhone and flow, Sarvam AI key, Claude API key, `VOICE_BRIDGE_TOKEN` — see AI_VOICE_ARCHITECTURE.md |
| Live updates | Socket.IO at `/api/v1/realtime` | ✅ Phase 7 | nginx WebSocket upgrade (in `infrastructure/deploy/nginx-hms.lumiodigital.store.conf`) |
| Payment gateway | `RazorpayClient` + `OnlinePaymentsService` (`payments/`) | ✅ Built, tested against a stand-in Razorpay with real signatures; 🔌 not tried with real keys | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`; webhook URL `https://hms.lumiodigital.store/api/v1/payments/razorpay/webhook` (events payment.captured, payment.failed, order.paid) |
| Object storage | `StorageService` S3 driver (`diagnostics/storage.service.ts`) | ✅ Built, tested against a stand-in S3; 🔌 not tried with a real bucket | `STORAGE_DRIVER=s3`, `S3_*` |
| Error monitoring | Sentry | ⏳ Phase 9 | `SENTRY_DSN` |
| FHIR R4 export | `interop/fhir.ts` | ✅ Built and tested: staff and patient exports as FHIR R4 Bundles (core resources only) | None |
| PACS / DICOM | `DicomWebClient` (`interop/dicomweb.ts`) | ✅ Study search (QIDO-RS) built and tested against a stand-in archive; 🔌 not connected to a real PACS | `DICOMWEB_URL`, optional `DICOMWEB_TOKEN`, `DICOMWEB_VIEWER_URL` |
| ABDM (India's national health stack) | — | 🔌 Not connected; reported as such on `GET /platform/interop` | ABDM sandbox credentials, HIP/HIU registration, the ABDM FHIR profiles and certification |

## Email (Resend)
`POST https://api.resend.com/emails` with a bearer key. Emails carry links only, never medical
content. Without a key, development mode logs `email not sent: provider not configured` with the
recipient domain and template name. The link and token are not logged.

## Notifications (Phase 7)
Domain changes write a `TransactionalOutbox` row in the same transaction. The in-process relay
(`OutboxWorker`) claims rows with `FOR UPDATE SKIP LOCKED`, creates patient notifications and pushes
live events, then marks the row PUBLISHED (retries with backoff; FAILED after 8 attempts, shown at
`GET /platform/jobs`). Each notification is delivered per channel with its own retries (1, 5, 30,
120 minutes; FAILED after 5) and can be retried by a hospital admin. A channel without a connected
provider records `SKIPPED` with the reason — never "sent". Email uses Resend with an
`Idempotency-Key` per delivery.

To connect an SMS provider: implement `SmsProvider.send()` (map provider errors to
`retryable`), register it in `notifications.module.ts` when `SMS_PROVIDER` names it, add the value to
the `SMS_PROVIDER` enum in `common/config/env.ts`, and register DLT templates matching the hospital's
SMS wording (`PUT /hospitals/:id/notifications/templates`, channel SMS, ≤ 320 characters).

## Interoperability (2026-12-20)

**FHIR R4 export.** `GET /hospitals/:id/patients/:patientId/fhir` (staff) and `GET /patients/me/fhir`
(patient) return a `collection` Bundle: Patient (Lumio patient ID as the official identifier),
Encounter per visit, vital signs as Observations with LOINC codes (blood pressure as a panel with
systolic/diastolic components), Condition (ICD-10 when the doctor coded one), AllergyIntolerance,
MedicationRequest per finalized prescription line, and DiagnosticReports for **released** lab and scan
reports (lab results as Observations with flags and reference ranges). Every reference resolves inside
the Bundle. It uses FHIR core only and does **not** claim ABDM/NDHM profiles; those need the ABDM
specifications and certification.

**Imaging archive (PACS).** Lumio HMS does not store or display DICOM images. With `DICOMWEB_URL` set, a
scan order can look up the archive's studies by accession number (the Lumio order number, e.g.
`LUM-RO-000001`) and patient ID (the Lumio patient ID). To make this work, configure the modality worklist
or the radiographer's workflow so studies carry those two values. A viewer link appears when
`DICOMWEB_VIEWER_URL` is set (e.g. an OHIF viewer). Untested against a real archive: test with the
hospital's PACS vendor before relying on it.

**ABDM.** Not built. Needs: ABDM sandbox client ID and secret, HIP (and if needed HIU) registration,
the current ABDM FHIR profiles, consent-manager flows, and certification. The FHIR export above is the
starting point for that work.

## Payments, messaging, storage and voice (2026-12-20)
**Razorpay.** The patient presses "Pay" on the website's Bills page; the API creates a Razorpay order
for exactly what is owed and the browser opens Razorpay's own checkout (card and UPI details never
touch Lumio). The payment is applied only after the server checks Razorpay's signature **and** fetches
the payment from Razorpay (right order, amount and currency; authorized-only payments are captured).
The signed webhook applies it if the browser closed first. Checkout, webhook and retries end in one
payment (`razorpay:<payment id>` idempotency key). Money taken after the bill was paid at the counter,
or a second payment on one order, is marked **Needs review** (Billing → Online payments) and never
applied twice. Refunds of online payments go back through Razorpay first.

**MSG91 / WhatsApp.** India delivers only approved templates. For each message type, the hospital
admin enters the provider template (MSG91 template id, or WhatsApp template name and language) and
which safe values fill its variables, in order (`patientFirstName`, `hospitalName`, `reference`, `date`,
`time`, `doctorName`, `tokenNumber`, `amount`, `portalUrl`, `hospitalPhone`). Without a template the
delivery is SKIPPED with the reason. Outages retry with backoff; rejected templates fail at once.

**S3.** Objects are written once (`If-None-Match: *`), with a SHA-256 checksum, AES256 server-side
encryption and no public ACL. Switch with `STORAGE_DRIVER=s3` after copying existing files with
`pnpm --filter @lumio/api storage:copy-to-s3` (safe to run again; it skips files already there).

**Exotel flows for the AI receptionist.** Inbound flow per hospital: *Voicebot* applet with URL
`wss://hms.lumiodigital.store/voice/exotel/stream?key=<BRIDGE_STREAM_KEY>&hospital=<hospital id>&lang=en`
(or `lang=ta`), then *Passthru* to `https://hms.lumiodigital.store/voice/exotel/after-bot?key=<BRIDGE_STREAM_KEY>`:
on success → *Connect* to the hospital's reception number, on failure → *Hangup*. The bridge answers
"connect" for transfers, emergencies, any failure and any call it does not know. Reminder calls use a
second flow per hospital (same Voicebot URL), listed in `EXOTEL_OUTBOUND_FLOWS`; the reminder text is
sent in the call's `CustomField`. **Verify with a real Exotel account:** the Voicebot message format
and whether `CustomField` reaches the stream's `custom_parameters` are written to Exotel's published
documentation but have not been tried.
