-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('PORTAL', 'EMAIL', 'SMS', 'WHATSAPP', 'VOICE');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "VoiceCallDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "VoiceCallStatus" AS ENUM ('RINGING', 'IN_PROGRESS', 'TRANSFERRED', 'COMPLETED', 'FAILED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "VoiceCallOutcome" AS ENUM ('BOOKED', 'RESCHEDULED', 'CANCELLED', 'INFORMATION', 'TRANSFERRED', 'EMERGENCY_ESCALATED', 'NO_ACTION', 'FAILED');

-- CreateEnum
CREATE TYPE "VoiceToolStatus" AS ENUM ('SUCCEEDED', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "VoiceTransferReason" AS ENUM ('CALLER_REQUEST', 'NOT_UNDERSTOOD', 'BOOKING_FAILED', 'COMPLAINT', 'ACCOUNT_HELP', 'EXCEPTION', 'EMERGENCY');

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "hospitalId" UUID,
    "eventType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "notificationId" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "destination" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "hospitalId" UUID,
    "eventType" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_agent_configurations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "phoneNumber" TEXT,
    "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "workingHours" JSONB NOT NULL DEFAULT '[]',
    "transferNumber" TEXT,
    "emergencyNumber" TEXT NOT NULL DEFAULT '112',
    "greeting" TEXT,
    "recordCalls" BOOLEAN NOT NULL DEFAULT false,
    "keepTranscripts" BOOLEAN NOT NULL DEFAULT false,
    "transcriptRetentionDays" INTEGER NOT NULL DEFAULT 30,
    "recordingRetentionDays" INTEGER NOT NULL DEFAULT 30,
    "outboundRemindersEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "voice_agent_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_faqs" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "voice_faqs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_calls" (
    "id" UUID NOT NULL,
    "callNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "direction" "VoiceCallDirection" NOT NULL,
    "provider" TEXT NOT NULL,
    "providerCallId" TEXT NOT NULL,
    "callerMasked" TEXT,
    "callerHash" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" "VoiceCallStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "outcome" "VoiceCallOutcome",
    "patientId" UUID,
    "appointmentId" UUID,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMPTZ(3),
    "durationSeconds" INTEGER,
    "costPaise" INTEGER,
    "errorCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_events" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_transcripts" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "speaker" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_transcripts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_recordings" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "storageKey" TEXT NOT NULL,
    "durationSeconds" INTEGER,
    "deleteAfter" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_recordings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_agent_tool_executions" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "tool" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "output" JSONB,
    "status" "VoiceToolStatus" NOT NULL,
    "errorCode" TEXT,
    "durationMs" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_agent_tool_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_transfers" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "reason" "VoiceTransferReason" NOT NULL,
    "toNumber" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_consents" (
    "id" UUID NOT NULL,
    "callId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_patientId_createdAt_idx" ON "notifications"("patientId", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_hospitalId_createdAt_idx" ON "notifications"("hospitalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupeKey_patientId_key" ON "notifications"("dedupeKey", "patientId");

-- CreateIndex
CREATE INDEX "notification_deliveries_status_nextAttemptAt_idx" ON "notification_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_notificationId_channel_key" ON "notification_deliveries"("notificationId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_patientId_channel_key" ON "notification_preferences"("patientId", "channel");

-- CreateIndex
CREATE INDEX "notification_templates_eventType_channel_idx" ON "notification_templates"("eventType", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "voice_agent_configurations_hospitalId_key" ON "voice_agent_configurations"("hospitalId");

-- CreateIndex
CREATE INDEX "voice_faqs_hospitalId_language_idx" ON "voice_faqs"("hospitalId", "language");

-- CreateIndex
CREATE UNIQUE INDEX "voice_calls_callNumber_key" ON "voice_calls"("callNumber");

-- CreateIndex
CREATE INDEX "voice_calls_hospitalId_startedAt_idx" ON "voice_calls"("hospitalId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "voice_calls_provider_providerCallId_key" ON "voice_calls"("provider", "providerCallId");

-- CreateIndex
CREATE INDEX "voice_call_events_callId_at_idx" ON "voice_call_events"("callId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "voice_call_transcripts_callId_seq_key" ON "voice_call_transcripts"("callId", "seq");

-- CreateIndex
CREATE INDEX "voice_call_recordings_deleteAfter_idx" ON "voice_call_recordings"("deleteAfter");

-- CreateIndex
CREATE INDEX "voice_agent_tool_executions_callId_at_idx" ON "voice_agent_tool_executions"("callId", "at");

-- CreateIndex
CREATE INDEX "voice_agent_tool_executions_tool_status_idx" ON "voice_agent_tool_executions"("tool", "status");

-- CreateIndex
CREATE INDEX "voice_call_transfers_callId_idx" ON "voice_call_transfers"("callId");

-- CreateIndex
CREATE UNIQUE INDEX "voice_call_consents_callId_type_key" ON "voice_call_consents"("callId", "type");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_agent_configurations" ADD CONSTRAINT "voice_agent_configurations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_faqs" ADD CONSTRAINT "voice_faqs_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_events" ADD CONSTRAINT "voice_call_events_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_transcripts" ADD CONSTRAINT "voice_call_transcripts_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_recordings" ADD CONSTRAINT "voice_call_recordings_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_agent_tool_executions" ADD CONSTRAINT "voice_agent_tool_executions_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_transfers" ADD CONSTRAINT "voice_call_transfers_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_consents" ADD CONSTRAINT "voice_call_consents_callId_fkey" FOREIGN KEY ("callId") REFERENCES "voice_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────── Hand-written constraints (see docs/DATABASE_DESIGN.md, Phase 7) ─────────

-- One template per (default or hospital, event, channel).
CREATE UNIQUE INDEX "notification_templates_default_uq" ON "notification_templates" ("eventType", "channel") WHERE "hospitalId" IS NULL;
CREATE UNIQUE INDEX "notification_templates_hospital_uq" ON "notification_templates" ("hospitalId", "eventType", "channel") WHERE "hospitalId" IS NOT NULL;
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_body_chk" CHECK (length(btrim("body")) > 0);

ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_attempts_chk" CHECK ("attempts" >= 0);
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_sent_chk" CHECK (("status" = 'SENT') = ("sentAt" IS NOT NULL));

-- A notification is a record of what was sent: never deleted; only readAt may change.
CREATE OR REPLACE FUNCTION notifications_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notifications are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."dedupeKey" IS DISTINCT FROM OLD."dedupeKey" OR NEW."patientId" IS DISTINCT FROM OLD."patientId"
     OR NEW."title" IS DISTINCT FROM OLD."title" OR NEW."body" IS DISTINCT FROM OLD."body"
     OR NEW."eventType" IS DISTINCT FROM OLD."eventType" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'only readAt of a notification can change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER notifications_guard BEFORE UPDATE OR DELETE ON "notifications" FOR EACH ROW EXECUTE FUNCTION notifications_guard();

-- Voice configuration sanity.
ALTER TABLE "voice_agent_configurations" ADD CONSTRAINT "voice_config_retention_chk"
  CHECK ("transcriptRetentionDays" BETWEEN 1 AND 365 AND "recordingRetentionDays" BETWEEN 1 AND 365);
ALTER TABLE "voice_agent_configurations" ADD CONSTRAINT "voice_config_languages_chk"
  CHECK (cardinality("languages") > 0 AND "languages" <@ ARRAY['en', 'ta']::text[]);
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_time_chk" CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt");
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_language_chk" CHECK ("language" IN ('en', 'ta'));

-- Call history is evidence of what the AI did: events, tool executions, transfers and consents are append-only.
CREATE TRIGGER voice_call_events_append_only BEFORE UPDATE OR DELETE ON "voice_call_events" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER voice_tool_executions_append_only BEFORE UPDATE OR DELETE ON "voice_agent_tool_executions" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER voice_call_transfers_append_only BEFORE UPDATE OR DELETE ON "voice_call_transfers" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER voice_call_consents_append_only BEFORE UPDATE OR DELETE ON "voice_call_consents" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER voice_calls_no_delete BEFORE DELETE ON "voice_calls" FOR EACH ROW EXECUTE FUNCTION reject_delete();
-- Transcripts and recordings may be deleted (retention), but never edited.
CREATE OR REPLACE FUNCTION reject_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be edited', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER voice_call_transcripts_no_update BEFORE UPDATE ON "voice_call_transcripts" FOR EACH ROW EXECUTE FUNCTION reject_update();
CREATE TRIGGER voice_call_recordings_no_update BEFORE UPDATE ON "voice_call_recordings" FOR EACH ROW EXECUTE FUNCTION reject_update();

CREATE SEQUENCE IF NOT EXISTS "voice_call_number_seq";
