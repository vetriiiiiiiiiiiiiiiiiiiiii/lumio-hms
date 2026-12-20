-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "vars" JSONB NOT NULL DEFAULT '{}';

-- vars is part of the record of what was sent: frozen like the text.
CREATE OR REPLACE FUNCTION notifications_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notifications are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."dedupeKey" IS DISTINCT FROM OLD."dedupeKey" OR NEW."patientId" IS DISTINCT FROM OLD."patientId"
     OR NEW."title" IS DISTINCT FROM OLD."title" OR NEW."body" IS DISTINCT FROM OLD."body"
     OR NEW."vars" IS DISTINCT FROM OLD."vars"
     OR NEW."eventType" IS DISTINCT FROM OLD."eventType" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'only readAt of a notification can change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
