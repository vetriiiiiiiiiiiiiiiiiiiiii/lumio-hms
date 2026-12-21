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
| PACS / DICOM | `DicomWebClient` (`interop/dicomweb.ts`) | ✅ Study search (QIDO-RS) with bearer or basic credentials and viewer links, tested against a stand-in archive; 🔌 not connected to a real PACS | `DICOMWEB_URL`, `DICOMWEB_TOKEN` or `DICOMWEB_USERNAME`/`DICOMWEB_PASSWORD`, `DICOMWEB_VIEWER_URL` |
| ABDM (India's national health records), as a HIP | `abdm/` | ✅ Discovery, OTP linking, staff linking, consent, encrypted transfer: built from NHA's published sample code and tested against a stand-in gateway and HIU; encryption cross-checked against BouncyCastle in CI; 🔌 never run against the ABDM sandbox | `ABDM_GATEWAY_URL`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_GATEWAY_JWKS_URL`, `ABDM_CM_ID`, `ABDM_OTP_SMS_TEMPLATE_ID`; each hospital's HIP id |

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
the Bundle. It uses FHIR core only and does **not** claim ABDM/NDHM (NRCeS) profiles.

**Imaging archive (PACS).** Lumio HMS does not store or display DICOM images. With `DICOMWEB_URL` set, a
scan order can look up the archive's studies by accession number (the Lumio order number, e.g.
`LUM-RO-000001`) and patient ID (the Lumio patient ID). To make this work, configure the modality worklist
or the radiographer's workflow so studies carry those two values. A viewer link appears when
`DICOMWEB_VIEWER_URL` is set (e.g. an OHIF viewer); it can use `{studyUid}`, `{accession}` and
`{patientId}`. The archive can take a bearer token (`DICOMWEB_TOKEN`) or HTTP basic credentials
(`DICOMWEB_USERNAME`/`DICOMWEB_PASSWORD`), not both. Rejected credentials show staff
`PACS_AUTH_FAILED`; an archive that does not answer shows `PACS_UNAVAILABLE`. Redirects are refused, so
credentials never follow a redirect to another host. Untested against a real archive: test with the
hospital's PACS vendor (their DICOMweb URL, the auth they use, and the viewer link format) before relying on it.

### ABDM (Health Information Provider)

Lumio acts as a **HIP**: patients can pull their visits from Lumio into an ABDM PHR app (Aarogya
Setu, ABHA app, others), and records go to other hospitals or apps (HIUs) only under a consent
artefact the patient approved. Lumio is **not** an HIU (it does not fetch other providers' records)
and does not create ABHA numbers (Milestone 1). Code: `apps/api/src/abdm/`.

**Where the contract comes from.** ABDM's documentation pages are rendered by JavaScript and could not
be read from here, so the paths, headers and message shapes follow NHA's own public v3 sample code
(github.com/NHA-ABDM/ABDM-wrapper, `application-v3.properties`, `GatewayURL.java` and its request
classes; and ABDM-MOCK-HIP for encryption). **None of it has been run against the ABDM sandbox.**
Confirm every path and field there before certification; the paths are in one place (`abdm/gateway.ts`).

**What it does.**
1. *Discovery.* The gateway asks whether this hospital has records for a person. Lumio matches only on an
   ABHA address or number already recorded for the patient, or on a verified mobile on file **plus** the
   same name, gender and year of birth. Never on a name alone; two candidates count as no match. It offers
   only visits whose records are released to the patient (finalized, released consultation notes; finalized
   prescriptions; released lab and scan reports), grouped by hiType (`OPConsultation`, `Prescription`,
   `DiagnosticReport`).
2. *Linking by the patient.* Lumio texts a 6-digit code to the phone on file (DLT template
   `ABDM_OTP_SMS_TEMPLATE_ID`, one variable, through MSG91). Only a hash is stored; 10 minutes; 5 tries.
   On success the visits become linked care contexts and the ABHA address is recorded as verified.
3. *Linking by staff.* Reception records the ABHA address from the patient's card (Patients → profile →
   *ABHA and ABDM sharing*), then presses *Link to ABHA* on a visit. Lumio asks ABDM for a link token for
   that ABHA (kept encrypted and reused until it expires) and sends the care context; ABDM confirms it later.
4. *Consent.* The consent manager sends the artefact. Lumio keeps it only if it names this patient's ABHA,
   care contexts linked here and a valid date range; it records revocation and expiry.
5. *Transfer.* For a health-information request under a granted, unexpired consent, Lumio builds one FHIR
   `document` Bundle per visit and consented hiType (Composition first, SNOMED CT record type), encrypts
   each for the HIU's key, posts them to the HIU's `dataPushUrl`, and reports the result to the gateway.
   Requests outside the consent's dates, with an unsupported or expired key, or for an http or private-network
   push address are refused.

**Encryption.** ECDH on Curve25519 in BouncyCastle's Weierstrass form, HKDF-SHA256 and AES-256-GCM, exactly as
NHA's sample HIP/HIU code does it (`abdm/fidelius.ts`). The CI job `abdm-fidelius` checks it against
BouncyCastle itself in both directions on every push.

**Security.** Every gateway call must carry a bearer token signed by the gateway, checked against its
published keys (`ABDM_GATEWAY_JWKS_URL`); without it the call is refused before anything is stored. Calls
are stored once per `REQUEST-ID`, answered 202, processed, and retried from the inbox if the gateway could
not take the answer. Patient details in the inbox are deleted once processed; processed rows go after three days.

**To connect (sandbox first).**
1. Register at the ABDM sandbox (sandbox.abdm.gov.in) and get a client id and secret.
2. Register each hospital as a facility (HFR) and HIP; enter the HIP id in *Hospitals* (platform admin).
3. Register the bridge (callback) URL `https://hms.lumiodigital.store/api/v1/abdm`; the gateway appends
   the `/api/v3/...` paths.
4. Set `ABDM_GATEWAY_URL=https://dev.abdm.gov.in/api/hiecm`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`,
   `ABDM_CM_ID=sbx`, and `ABDM_GATEWAY_JWKS_URL` (the gateway's certificate URL, from the sandbox
   documentation). Register an SMS template for the linking code and set `ABDM_OTP_SMS_TEMPLATE_ID`.
5. In the sandbox, run discovery, linking, a consent and a data request from the sandbox PHR app and HIU,
   and fix whatever differs from NHA's sample code. Run the documents through the NRCeS FHIR validator.
6. Then apply for certification (functional and security testing) before production (`apis.abdm.gov.in`, `ABDM_CM_ID=abdm`).

**Not built.** ABHA creation and verification (Milestone 1), acting as an HIU, discharge summaries and
other hiTypes, checking the consent manager's signature on the artefact (the gateway token is checked),
the NRCeS profiles, and SMS deep links (`patients/sms/notify`).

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
