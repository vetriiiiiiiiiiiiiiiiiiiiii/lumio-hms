-- AlterTable
ALTER TABLE "support_access_grants" ADD COLUMN     "requestedMinutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_minutes_chk" CHECK ("requestedMinutes" BETWEEN 15 AND 480);
