-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('PRESCRIPTION', 'LAB_REPORT', 'RADIOLOGY_REPORT', 'INVOICE', 'PAYMENT_RECEIPT', 'DISCHARGE_SUMMARY');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('CURRENT', 'SUPERSEDED', 'CANCELLED');

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "sourceId" UUID NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'CURRENT',
    "releasedToPatient" BOOLEAN NOT NULL,
    "fileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "generatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "statusChangedAt" TIMESTAMPTZ(3),

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_access_logs" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "via" TEXT NOT NULL,
    "requestId" TEXT,
    "ipAddress" TEXT,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "documents_sourceKey_key" ON "documents"("sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "documents_storageKey_key" ON "documents"("storageKey");

-- CreateIndex
CREATE INDEX "documents_patientId_generatedAt_idx" ON "documents"("patientId", "generatedAt");

-- CreateIndex
CREATE INDEX "documents_hospitalId_kind_generatedAt_idx" ON "documents"("hospitalId", "kind", "generatedAt");

-- CreateIndex
CREATE INDEX "documents_sourceId_idx" ON "documents"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "documents_kind_sourceId_version_key" ON "documents"("kind", "sourceId", "version");

-- CreateIndex
CREATE INDEX "document_access_logs_documentId_at_idx" ON "document_access_logs"("documentId", "at");

-- CreateIndex
CREATE INDEX "document_access_logs_userId_at_idx" ON "document_access_logs"("userId", "at");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_access_logs" ADD CONSTRAINT "document_access_logs_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_access_logs" ADD CONSTRAINT "document_access_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity rules Prisma cannot express (docs/DATABASE_DESIGN.md, Saved documents).
ALTER TABLE "documents" ADD CONSTRAINT "documents_sha256_chk" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "documents" ADD CONSTRAINT "documents_version_chk" CHECK ("version" >= 1);
ALTER TABLE "documents" ADD CONSTRAINT "documents_size_chk" CHECK ("sizeBytes" > 0);
ALTER TABLE "document_access_logs" ADD CONSTRAINT "document_access_logs_via_chk" CHECK ("via" IN ('staff', 'patient'));

-- A saved copy never changes; only its status may move on from CURRENT (once), and never back.
CREATE FUNCTION documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'saved documents cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF ROW(NEW."id", NEW."hospitalId", NEW."patientId", NEW."kind", NEW."sourceId", NEW."sourceKey", NEW."number", NEW."title", NEW."version", NEW."releasedToPatient", NEW."fileName", NEW."storageKey", NEW."sha256", NEW."sizeBytes", NEW."generatedAt")
     IS DISTINCT FROM ROW(OLD."id", OLD."hospitalId", OLD."patientId", OLD."kind", OLD."sourceId", OLD."sourceKey", OLD."number", OLD."title", OLD."version", OLD."releasedToPatient", OLD."fileName", OLD."storageKey", OLD."sha256", OLD."sizeBytes", OLD."generatedAt") THEN
    RAISE EXCEPTION 'a saved document cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" AND OLD."status" <> 'CURRENT' THEN
    RAISE EXCEPTION 'a superseded or cancelled document stays that way' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER documents_guard BEFORE UPDATE OR DELETE ON "documents" FOR EACH ROW EXECUTE FUNCTION documents_guard();

CREATE FUNCTION document_access_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'document access logs are append-only' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER document_access_logs_append_only BEFORE UPDATE OR DELETE ON "document_access_logs" FOR EACH ROW EXECUTE FUNCTION document_access_logs_append_only();

-- Hospital isolation in the database, like every other hospital table.
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "documents" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
