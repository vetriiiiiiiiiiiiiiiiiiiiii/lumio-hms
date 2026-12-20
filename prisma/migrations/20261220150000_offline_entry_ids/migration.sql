-- AlterTable
ALTER TABLE "medication_administrations" ADD COLUMN     "clientId" UUID;

-- AlterTable
ALTER TABLE "nursing_notes" ADD COLUMN     "clientId" UUID,
ADD COLUMN     "writtenAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "nursing_observations" ADD COLUMN     "clientId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "medication_administrations_clientId_key" ON "medication_administrations"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "nursing_notes_clientId_key" ON "nursing_notes"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "nursing_observations_clientId_key" ON "nursing_observations"("clientId");


-- A note's written time can be earlier than when it reached the server, never later.
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_written_chk" CHECK ("writtenAt" IS NULL OR "writtenAt" <= "createdAt" + interval '5 minutes');
