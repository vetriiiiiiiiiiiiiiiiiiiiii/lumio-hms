# Lumio AI Receptionist — Architecture (design; implementation Phase 7)

## Components
```
PSTN caller ─► Cloud telephony (Exotel / Knowlarity — evaluate) ─► media stream (WebSocket)
   ─► VoiceGateway (API, apps/api/src/voice-agent)
        ├─ SttAdapter (streaming, en-IN / ta-IN)
        ├─ ConversationEngine ─► LlmAdapter (tool calling)
        │     └─ ToolRegistry ─► existing services (appointments, patients, hospitals…)
        ├─ TtsAdapter (streaming, barge-in aware)
        └─ TransferAdapter (warm/cold transfer to reception number)
```

## Rules
1. The AI introduces itself as an AI virtual receptionist.
2. Tools are the **only** way to read or write HMS data. Each tool has a Zod input schema, a
   permission (a dedicated `voice-agent` service principal per hospital), a timeout and an
   idempotency key, and is logged in `VoiceAgentToolExecution`.
3. The AI speaks "confirmed" only after the `createAppointment` tool returns a committed booking
   reference.
4. An emergency classifier runs on every utterance *before* the LLM turn. A hit → scripted
   emergency message + configured emergency number + transfer. The appointment flow stops.
5. No diagnosis, triage advice or prescription. These are refused by system prompt and output
   filter.
6. Transfer on: request for a human, 2 consecutive misunderstandings, tool failure, complaint,
   account-sensitive request, or admin exception.
7. Recording and transcripts are off by default. They are enabled per hospital with spoken consent
   (`VoiceCallConsent`), stored privately and purged by retention policy.
8. Outbound calls are limited to transactional purposes. Each call checks consent, communication
   preference, DND/TRAI windows and the hospital calling hours.

## Provider evaluation checklist (Exotel, Knowlarity, others)
Bidirectional media streaming, latency from Indian PoPs, DID number porting, call transfer API,
recording controls, DLT/TRAI compliance support, per-minute pricing, SLA, sandbox availability.

## Data models
VoiceCall, VoiceCallEvent, VoiceCallTranscript, VoiceCallRecording, VoiceAgentConfiguration,
VoiceAgentToolExecution, VoiceCallTransfer, VoiceCallConsent (added in the Phase 7 migration).

## Status
Not implemented. No provider credentials exist yet. Nothing in the product claims this works.
