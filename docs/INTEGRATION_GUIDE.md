# Lumio HMS — Integration Guide

Every external system sits behind an adapter interface in `apps/api/src/integrations` (or the
owning module). An adapter without credentials reports `configured: false`. It never simulates
success.

| Integration | Interface | Status | Required configuration |
|-------------|-----------|--------|------------------------|
| Transactional email | `EmailProvider` | ✅ Resend adapter implemented (Phase 1) | `RESEND_API_KEY`, `EMAIL_FROM` |
| SMS | `SmsProvider` | ⏳ Phase 7 | Provider + DLT template IDs |
| WhatsApp | `WhatsAppProvider` | ⏳ Phase 7 | BSP credentials, approved templates |
| Cloud telephony | `TelephonyProvider` | ⏳ Phase 7 | Exotel/Knowlarity account, DID numbers |
| Speech-to-text / Text-to-speech | `SttProvider` / `TtsProvider` | ⏳ Phase 7 | Vendor keys (en-IN, ta-IN) |
| LLM | `LlmProvider` | ⏳ Phase 7 | Model provider key |
| Payment gateway | `PaymentGateway` | ⏳ Phase 5 | Gateway keys + webhook secret |
| Object storage | `ObjectStorage` (S3 API) | ⏳ Phase 4 | Endpoint, bucket, keys |
| Error monitoring | Sentry | ⏳ Phase 9 | `SENTRY_DSN` |
| ABDM / FHIR | `InteroperabilityGateway` | ⏳ design only | ABDM sandbox credentials, HIP/HIU registration |
| PACS / DICOM | `ImagingArchive` | ⏳ boundary only | PACS vendor details |

## Email (Resend)
`POST https://api.resend.com/emails` with a bearer key. Emails carry links only, never medical
content. Without a key, development mode logs `email not sent: provider not configured` with the
recipient domain and template name. The link and token are not logged.
