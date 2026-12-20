# Lumio HMS — Integration Guide

Every external system sits behind an adapter interface in `apps/api/src/integrations` (or the
owning module). An adapter without credentials reports `configured: false`. It never simulates
success.

| Integration | Interface | Status | Required configuration |
|-------------|-----------|--------|------------------------|
| Transactional email | `EmailProvider` | ✅ Resend adapter implemented (Phase 1) | `RESEND_API_KEY`, `EMAIL_FROM` |
| SMS | `SmsProvider` (`notifications/channels.ts`) | 🔌 Interface + `NotConnectedSmsProvider` (deliveries recorded as SKIPPED) | Provider account (e.g. MSG91, Gupshup, Exotel SMS), DLT entity + template IDs; then implement the adapter and add it to `SMS_PROVIDER` |
| WhatsApp | `WhatsAppProvider` | 🔌 Interface + not-connected adapter | Meta Cloud API or BSP credentials, approved templates |
| Outbound reminder calls | `OutboundVoiceProvider` | 🔌 Interface + not-connected adapter | Telephony account + the voice bridge |
| AI receptionist (inbound) | Voice bridge → `/voice/bridge/*` | ✅ HMS side built and tested; 🔌 bridge not built | Exotel/Knowlarity account and DID, STT/TTS (en-IN, ta-IN) and LLM keys, `VOICE_BRIDGE_TOKEN`, `TELEPHONY_PROVIDER` — see AI_VOICE_ARCHITECTURE.md |
| Live updates | Socket.IO at `/api/v1/realtime` | ✅ Phase 7 | nginx WebSocket upgrade (in `infrastructure/deploy/nginx-hms.lumiodigital.store.conf`) |
| Payment gateway | `PaymentGateway` | ⏳ Phase 5 | Gateway keys + webhook secret |
| Object storage | `ObjectStorage` (S3 API) | ⏳ Phase 4 | Endpoint, bucket, keys |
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
