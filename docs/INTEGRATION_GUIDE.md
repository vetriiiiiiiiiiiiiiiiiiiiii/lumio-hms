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
| ABDM / FHIR | `InteroperabilityGateway` | ⏳ design only | ABDM sandbox credentials, HIP/HIU registration |
| PACS / DICOM | `ImagingArchive` | ⏳ boundary only | PACS vendor details |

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
