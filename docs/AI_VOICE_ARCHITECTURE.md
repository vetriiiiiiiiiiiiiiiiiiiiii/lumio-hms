# Lumio AI Receptionist — Architecture

## Status (Phase 7, 2026-12-19)
**Built and tested in the HMS:** configuration per hospital, the approved tool layer, the emergency
screen, the call record (events, tool calls, transfers, consent, transcripts, recordings), retention,
analytics, the admin screens, and reminder calls as a notification channel.

**Voice bridge built (2026-12-20), not yet tried on a real phone line:** `apps/voice-bridge` answers
Exotel's Voicebot stream, cuts the caller's audio into sentences (adaptive noise floor; talking over
the receptionist stops its speech), uses Sarvam AI for speech recognition and synthesis (en-IN,
ta-IN), and runs the conversation on Claude (`claude-opus-5-5`, low effort for quick replies,
server-side refusal fallbacks) in a manual tool loop limited to the HMS tools plus
`transfer_to_staff` and `end_call`. Reminder calls go through Exotel's Connect API
(`TELEPHONY_PROVIDER=exotel`), only 09:00–21:00 hospital time. Until the accounts, flows and keys are
set, no call reaches the AI and the admin screen says "Not connected". Real test calls in English and
Tamil are required before go-live (latency, Tamil recognition quality, interruptions, transfers).

**Consent, recordings and costs (2026-12-20).** When the hospital keeps recordings or transcripts, the
receptionist asks right after the greeting ("may we record this call and keep a written transcript?
Please say yes or no"). Only a clear yes (English or Tamil) counts; a no, doubt ("not sure") or two
unclear answers count as no, and the answer is recorded as `VoiceCallConsent`. Until a yes, nothing is
transcribed into the HMS and nothing is recorded; the consent answer itself is not kept. With a yes to
recording, both sides are mixed into one 8 kHz WAV (the receptionist's speech cut where the caller
interrupted, 30 minutes at most) and uploaded when the call ends; the HMS checks the consent again and
deletes it after the hospital's retention period. Each call's cost (Claude tokens, speech seconds and
characters, phone minutes) is sent with the call's end when all prices are configured.

## Components
```
Caller ─► Cloud telephony (Exotel / Knowlarity) ─► audio stream
            └─► Voice bridge  apps/voice-bridge  [BUILT — tested with stand-ins]
                  ├─ Sarvam speech-to-text / text-to-speech (en-IN, ta-IN), barge-in, silence timers
                  ├─ Claude with tool calling, given AGENT_POLICY and the tool schemas
                  ├─ /exotel/after-bot tells the Exotel flow to connect to staff or hang up
                  └─ HTTPS + Bearer VOICE_BRIDGE_TOKEN ─► HMS API /api/v1/voice/bridge/*   [BUILT]
                                                           ├─ POST calls                 start (idempotent per provider call id)
                                                           ├─ POST calls/:id/screen      emergency screen, every caller utterance
                                                           ├─ POST calls/:id/tools/:tool the only way to read or change HMS data
                                                           ├─ POST calls/:id/transfer    hand over to the reception number
                                                           ├─ POST calls/:id/consent     RECORDING / TRANSCRIPT, once per call
                                                           ├─ POST calls/:id/transcript  stored only if allowed (see below)
                                                           ├─ POST calls/:id/recording   audio file, stored privately, if allowed
                                                           └─ POST calls/:id/end         outcome derived from what happened
```
The bridge never touches the database. It is a separate process so audio streaming and model
latency never load the HMS API, and so the HMS can be tested without any provider.

## Tools (`apps/api/src/voice/voice-tools.service.ts`)
`get_hospital_info`, `search_departments`, `search_doctors`, `get_available_slots`, `find_patient`,
`register_patient`, `create_appointment`, `check_appointments`, `reschedule_appointment`,
`cancel_appointment`, `get_faqs`. Each input is validated by a Zod schema in
`packages/validation/src/communication.ts` (served as JSON Schema at `GET /voice/bridge/tools`).
Every execution is logged in `VoiceAgentToolExecution` with phone numbers masked and names reduced
to initials, its status (SUCCEEDED / REJECTED / FAILED), error code and duration.

## Rules enforced by the backend (not only by the prompt)
1. The greeting says the caller is speaking to an AI virtual receptionist (English and Tamil).
2. **Identity before action:** `find_patient` needs phone *and* date of birth. Appointment tools act
   only for the patient identified on this call (`CALLER_NOT_IDENTIFIED`, `NOT_THE_CALLER`).
   Two records matching → `AMBIGUOUS_PATIENT`, transfer.
3. **No duplicate patients:** `register_patient` checks the duplicate detector; a probable match →
   `POSSIBLE_DUPLICATE`, transfer. Records are never merged by the AI.
4. **Confirmation:** booking, rescheduling and cancelling require `callerConfirmed: true` (the
   read-back was accepted); without it the schema rejects the call and nothing changes.
5. **Booked means committed:** `create_appointment` goes through the unified `BookingEngine` with
   source `AI_CALL` and actor `AI_AGENT`, so slot capacity, double-booking prevention and the patient
   notification are the same as for the website and reception. `booked: true` and an appointment
   number are returned only after the transaction commits; a refusal returns `ok: false` and a code.
6. **Emergencies first:** `POST /screen` runs a deterministic English/Tamil phrase screen
   (`voice/emergency.ts`) before the model sees the words. A hit records `emergency.detected`, sets
   the outcome `EMERGENCY_ESCALATED`, transfers, audits, and returns the scripted message with the
   hospital's emergency number. The call accepts no further tools. The screen errs towards
   escalation; it does not handle negation ("no chest pain") — a false alarm costs a transfer.
7. **No clinical advice:** the AI has no tool that returns clinical data; `AGENT_POLICY` forbids
   diagnosis, treatment and medicine advice; FAQs are hospital-entered practical answers.
8. **Hand-over:** `transfer` with a reason (caller request, not understood, booking failed,
   complaint, account help, exception, emergency). Turning the receptionist on requires a transfer number.
9. **Privacy:** transcripts are stored only when the hospital keeps them *and* the caller agreed on
   this call; recordings likewise. Both are deleted after the hospital's retention period by the
   hourly retention job. Caller numbers are stored masked plus a keyed hash, never in clear.
   Call events, tool executions, transfers and consents are append-only; calls are never deleted.
10. **Outbound calls** are reminder-type only (`appointment.reminder`, `appointment.schedule_affected`,
    `followup.reminder`), need the patient's `COMMUNICATION_VOICE` consent and preference, and the
    hospital's `outboundRemindersEnabled`. DND/TRAI scrubbing and calling windows belong to the
    telephony adapter and must be implemented with it.

## Provider evaluation checklist (Exotel, Knowlarity, others)
Bidirectional media streaming, latency from Indian PoPs, DID number porting, call transfer API,
recording controls, DLT/TRAI compliance support, per-minute pricing, SLA, sandbox availability.

## Data models
`VoiceAgentConfiguration`, `VoiceFaq`, `VoiceCall` (`LUM-CALL-…`), `VoiceCallEvent`,
`VoiceCallTranscript`, `VoiceCallRecording`, `VoiceAgentToolExecution`, `VoiceCallTransfer`,
`VoiceCallConsent` — migration `20261219141600_phase7_communication_voice`.

## Tests
`apps/api/test/voice.e2e-spec.ts` (49): configuration, bridge authentication, English and Tamil
calls, identification, confirmation gate, AI_CALL booking through the engine, a race for the last
slot (exactly one caller told "booked"), backend refusal, reschedule/cancel, cross-patient attempts,
registration and duplicate hand-over, emergencies in both languages, transfer, dropped and failed
calls, consent-gated transcripts and recordings, retention, append-only history, analytics, and a
reminder call recorded as skipped. `voice/emergency.spec.ts` covers the phrase screen.
