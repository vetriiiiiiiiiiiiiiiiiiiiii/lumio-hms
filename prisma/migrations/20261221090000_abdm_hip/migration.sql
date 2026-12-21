-- CreateEnum
CREATE TYPE "AbdmLinkState" AS ENUM ('PENDING', 'LINKED', 'FAILED');

-- CreateEnum
CREATE TYPE "AbdmLinkRequestStatus" AS ENUM ('PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AbdmConsentStatus" AS ENUM ('GRANTED', 'REVOKED', 'EXPIRED', 'DENIED');

-- CreateEnum
CREATE TYPE "AbdmTransferStatus" AS ENUM ('ACKNOWLEDGED', 'TRANSFERRED', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AbdmInboxStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "abdmHipId" TEXT;

-- CreateTable
CREATE TABLE "abdm_care_contexts" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "referenceNumber" TEXT NOT NULL,
    "display" TEXT NOT NULL,
    "hiTypes" TEXT[],
    "abhaAddress" TEXT NOT NULL,
    "linkedVia" TEXT NOT NULL,
    "state" "AbdmLinkState" NOT NULL DEFAULT 'PENDING',
    "requestId" TEXT,
    "error" TEXT,
    "linkedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "abdm_care_contexts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abdm_link_requests" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "transactionId" TEXT NOT NULL,
    "linkRefNumber" TEXT NOT NULL,
    "abhaAddress" TEXT NOT NULL,
    "careContexts" TEXT[],
    "otpHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" "AbdmLinkRequestStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "abdm_link_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abdm_consents" (
    "id" UUID NOT NULL,
    "consentId" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "status" "AbdmConsentStatus" NOT NULL,
    "hiTypes" TEXT[],
    "careContexts" TEXT[],
    "accessMode" TEXT NOT NULL,
    "dateFrom" TIMESTAMPTZ(3) NOT NULL,
    "dateTo" TIMESTAMPTZ(3) NOT NULL,
    "dataEraseAt" TIMESTAMPTZ(3) NOT NULL,
    "hiuId" TEXT,
    "purposeCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "abdm_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abdm_transfers" (
    "id" UUID NOT NULL,
    "transactionId" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "consentRowId" UUID NOT NULL,
    "status" "AbdmTransferStatus" NOT NULL,
    "dateFrom" TIMESTAMPTZ(3) NOT NULL,
    "dateTo" TIMESTAMPTZ(3) NOT NULL,
    "pushHost" TEXT NOT NULL,
    "entries" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "abdm_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abdm_link_tokens" (
    "id" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "abhaAddress" TEXT NOT NULL,
    "token" TEXT,
    "expiresAt" TIMESTAMPTZ(3),
    "requestId" TEXT,
    "pendingVisitIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "abdm_link_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abdm_inbound_messages" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "hipId" TEXT,
    "body" JSONB NOT NULL,
    "status" "AbdmInboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(3),

    CONSTRAINT "abdm_inbound_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "abdm_care_contexts_visitId_key" ON "abdm_care_contexts"("visitId");

-- CreateIndex
CREATE INDEX "abdm_care_contexts_patientId_idx" ON "abdm_care_contexts"("patientId");

-- CreateIndex
CREATE INDEX "abdm_care_contexts_requestId_idx" ON "abdm_care_contexts"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_care_contexts_hospitalId_referenceNumber_key" ON "abdm_care_contexts"("hospitalId", "referenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_link_requests_linkRefNumber_key" ON "abdm_link_requests"("linkRefNumber");

-- CreateIndex
CREATE INDEX "abdm_link_requests_hospitalId_status_idx" ON "abdm_link_requests"("hospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_consents_consentId_key" ON "abdm_consents"("consentId");

-- CreateIndex
CREATE INDEX "abdm_consents_patientId_idx" ON "abdm_consents"("patientId");

-- CreateIndex
CREATE INDEX "abdm_consents_hospitalId_status_idx" ON "abdm_consents"("hospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_transfers_transactionId_key" ON "abdm_transfers"("transactionId");

-- CreateIndex
CREATE INDEX "abdm_transfers_hospitalId_createdAt_idx" ON "abdm_transfers"("hospitalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_link_tokens_requestId_key" ON "abdm_link_tokens"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_link_tokens_hipId_abhaAddress_key" ON "abdm_link_tokens"("hipId", "abhaAddress");

-- CreateIndex
CREATE UNIQUE INDEX "abdm_inbound_messages_requestId_key" ON "abdm_inbound_messages"("requestId");

-- CreateIndex
CREATE INDEX "abdm_inbound_messages_status_receivedAt_idx" ON "abdm_inbound_messages"("status", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "hospitals_abdmHipId_key" ON "hospitals"("abdmHipId");

-- AddForeignKey
ALTER TABLE "abdm_care_contexts" ADD CONSTRAINT "abdm_care_contexts_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_care_contexts" ADD CONSTRAINT "abdm_care_contexts_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_care_contexts" ADD CONSTRAINT "abdm_care_contexts_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_link_requests" ADD CONSTRAINT "abdm_link_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_consents" ADD CONSTRAINT "abdm_consents_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_consents" ADD CONSTRAINT "abdm_consents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abdm_transfers" ADD CONSTRAINT "abdm_transfers_consentRowId_fkey" FOREIGN KEY ("consentRowId") REFERENCES "abdm_consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Constraints Prisma cannot express.
ALTER TABLE "abdm_link_requests" ADD CONSTRAINT "abdm_link_requests_attempts_check" CHECK ("attempts" BETWEEN 0 AND 5);
ALTER TABLE "abdm_consents" ADD CONSTRAINT "abdm_consents_range_check" CHECK ("dateFrom" <= "dateTo");
ALTER TABLE "abdm_transfers" ADD CONSTRAINT "abdm_transfers_range_check" CHECK ("dateFrom" <= "dateTo");
ALTER TABLE "abdm_care_contexts" ADD CONSTRAINT "abdm_care_contexts_linked_check" CHECK (("state" = 'LINKED') = ("linkedAt" IS NOT NULL));

-- Hospital isolation, as for every other hospital-scoped table (see 20261220045916_hospital_row_level_security).
ALTER TABLE "abdm_care_contexts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "abdm_care_contexts" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "abdm_care_contexts" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "abdm_link_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "abdm_link_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "abdm_link_requests" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "abdm_consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "abdm_consents" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "abdm_consents" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "abdm_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "abdm_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "abdm_transfers" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
