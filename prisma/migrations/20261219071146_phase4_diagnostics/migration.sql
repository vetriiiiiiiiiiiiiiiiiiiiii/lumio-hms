-- CreateEnum
CREATE TYPE "InvestigationPriority" AS ENUM ('ROUTINE', 'URGENT', 'STAT');

-- CreateEnum
CREATE TYPE "LabValueType" AS ENUM ('NUMERIC', 'TEXT', 'OPTION');

-- CreateEnum
CREATE TYPE "LabOrderItemStatus" AS ENUM ('ORDERED', 'COLLECTED', 'RECEIVED', 'IN_PROCESS', 'RESULTED', 'VERIFIED', 'RELEASED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LabSampleStatus" AS ENUM ('COLLECTED', 'RECEIVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "LabResultFlag" AS ENUM ('NORMAL', 'LOW', 'HIGH', 'CRITICAL_LOW', 'CRITICAL_HIGH', 'ABNORMAL');

-- CreateEnum
CREATE TYPE "RadiologyModality" AS ENUM ('XRAY', 'ULTRASOUND', 'CT', 'MRI', 'MAMMOGRAPHY', 'FLUOROSCOPY', 'OTHER');

-- CreateEnum
CREATE TYPE "RadiologyOrderStatus" AS ENUM ('ORDERED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'REPORTED', 'VERIFIED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RadiologyReportStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'FINAL');

-- CreateTable
CREATE TABLE "lab_tests" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "specimenType" TEXT NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "turnaroundHours" INTEGER NOT NULL DEFAULT 24,
    "instructions" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_parameters" (
    "id" UUID NOT NULL,
    "testId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT,
    "valueType" "LabValueType" NOT NULL DEFAULT 'NUMERIC',
    "options" TEXT[],
    "normalOptions" TEXT[],
    "decimals" INTEGER NOT NULL DEFAULT 1,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "lab_parameters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_reference_ranges" (
    "id" UUID NOT NULL,
    "parameterId" UUID NOT NULL,
    "sex" "Gender",
    "ageMinYears" INTEGER,
    "ageMaxYears" INTEGER,
    "low" DECIMAL(12,4),
    "high" DECIMAL(12,4),
    "criticalLow" DECIMAL(12,4),
    "criticalHigh" DECIMAL(12,4),
    "text" TEXT,

    CONSTRAINT "lab_reference_ranges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_packages" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_package_items" (
    "packageId" UUID NOT NULL,
    "testId" UUID NOT NULL,

    CONSTRAINT "lab_package_items_pkey" PRIMARY KEY ("packageId","testId")
);

-- CreateTable
CREATE TABLE "lab_orders" (
    "id" UUID NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID,
    "orderedByStaffId" UUID NOT NULL,
    "priority" "InvestigationPriority" NOT NULL DEFAULT 'ROUTINE',
    "clinicalNotes" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_order_items" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "testId" UUID NOT NULL,
    "packageId" UUID,
    "sampleId" UUID,
    "testName" TEXT NOT NULL,
    "priceSnapshot" DECIMAL(10,2) NOT NULL,
    "status" "LabOrderItemStatus" NOT NULL DEFAULT 'ORDERED',
    "resultVersion" INTEGER NOT NULL DEFAULT 1,
    "releasedVersion" INTEGER,
    "correctionReason" TEXT,
    "resultedAt" TIMESTAMPTZ(3),
    "resultedById" UUID,
    "verifiedAt" TIMESTAMPTZ(3),
    "releasedAt" TIMESTAMPTZ(3),
    "releasedById" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lab_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_samples" (
    "id" UUID NOT NULL,
    "sampleNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "specimenType" TEXT NOT NULL,
    "status" "LabSampleStatus" NOT NULL DEFAULT 'COLLECTED',
    "collectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "collectedById" UUID NOT NULL,
    "receivedAt" TIMESTAMPTZ(3),
    "receivedById" UUID,
    "rejectedAt" TIMESTAMPTZ(3),
    "rejectedById" UUID,
    "rejectionReason" TEXT,

    CONSTRAINT "lab_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_results" (
    "id" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "parameterId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "value" TEXT NOT NULL,
    "numericValue" DECIMAL(14,4),
    "unit" TEXT,
    "referenceText" TEXT,
    "referenceLow" DECIMAL(12,4),
    "referenceHigh" DECIMAL(12,4),
    "flag" "LabResultFlag" NOT NULL DEFAULT 'NORMAL',
    "comment" TEXT,
    "enteredById" UUID NOT NULL,
    "enteredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "lab_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_verifications" (
    "id" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "comment" TEXT,
    "staffId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_reports" (
    "id" UUID NOT NULL,
    "reportNumber" TEXT NOT NULL,
    "orderId" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_critical_alerts" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "parameterName" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "flag" "LabResultFlag" NOT NULL,
    "raisedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMPTZ(3),
    "acknowledgedById" UUID,
    "acknowledgeNote" TEXT,

    CONSTRAINT "lab_critical_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "radiology_services" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "modality" "RadiologyModality" NOT NULL,
    "bodyPart" TEXT,
    "price" DECIMAL(10,2) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 15,
    "preparationInstructions" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "radiology_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "radiology_orders" (
    "id" UUID NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "reportNumber" TEXT,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID,
    "serviceId" UUID NOT NULL,
    "orderedByStaffId" UUID NOT NULL,
    "serviceName" TEXT NOT NULL,
    "modality" "RadiologyModality" NOT NULL,
    "priceSnapshot" DECIMAL(10,2) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "priority" "InvestigationPriority" NOT NULL DEFAULT 'ROUTINE',
    "priorityReason" TEXT,
    "clinicalIndication" TEXT,
    "status" "RadiologyOrderStatus" NOT NULL DEFAULT 'ORDERED',
    "scheduledAt" TIMESTAMPTZ(3),
    "scheduleOverrideReason" TEXT,
    "technicianStaffId" UUID,
    "radiologistStaffId" UUID,
    "startedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "reportVersion" INTEGER NOT NULL DEFAULT 1,
    "verifiedAt" TIMESTAMPTZ(3),
    "releasedVersion" INTEGER,
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewedById" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "radiology_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "radiology_reports" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "RadiologyReportStatus" NOT NULL DEFAULT 'DRAFT',
    "findings" TEXT,
    "impression" TEXT,
    "correctionReason" TEXT,
    "authorStaffId" UUID NOT NULL,
    "submittedAt" TIMESTAMPTZ(3),
    "verifiedById" UUID,
    "verifiedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "radiology_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "radiology_attachments" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "radiology_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lab_tests_hospitalId_isActive_idx" ON "lab_tests"("hospitalId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "lab_tests_hospitalId_code_key" ON "lab_tests"("hospitalId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "lab_parameters_testId_code_key" ON "lab_parameters"("testId", "code");

-- CreateIndex
CREATE INDEX "lab_reference_ranges_parameterId_idx" ON "lab_reference_ranges"("parameterId");

-- CreateIndex
CREATE UNIQUE INDEX "lab_packages_hospitalId_code_key" ON "lab_packages"("hospitalId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "lab_orders_orderNumber_key" ON "lab_orders"("orderNumber");

-- CreateIndex
CREATE INDEX "lab_orders_hospitalId_createdAt_idx" ON "lab_orders"("hospitalId", "createdAt");

-- CreateIndex
CREATE INDEX "lab_orders_patientId_idx" ON "lab_orders"("patientId");

-- CreateIndex
CREATE INDEX "lab_orders_visitId_idx" ON "lab_orders"("visitId");

-- CreateIndex
CREATE INDEX "lab_order_items_orderId_idx" ON "lab_order_items"("orderId");

-- CreateIndex
CREATE INDEX "lab_order_items_status_idx" ON "lab_order_items"("status");

-- CreateIndex
CREATE UNIQUE INDEX "lab_samples_sampleNumber_key" ON "lab_samples"("sampleNumber");

-- CreateIndex
CREATE INDEX "lab_samples_orderId_idx" ON "lab_samples"("orderId");

-- CreateIndex
CREATE INDEX "lab_samples_hospitalId_status_idx" ON "lab_samples"("hospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "lab_results_orderItemId_parameterId_version_key" ON "lab_results"("orderItemId", "parameterId", "version");

-- CreateIndex
CREATE INDEX "lab_verifications_orderItemId_idx" ON "lab_verifications"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "lab_reports_reportNumber_key" ON "lab_reports"("reportNumber");

-- CreateIndex
CREATE UNIQUE INDEX "lab_reports_orderId_key" ON "lab_reports"("orderId");

-- CreateIndex
CREATE INDEX "lab_reports_patientId_idx" ON "lab_reports"("patientId");

-- CreateIndex
CREATE INDEX "lab_critical_alerts_hospitalId_acknowledgedAt_idx" ON "lab_critical_alerts"("hospitalId", "acknowledgedAt");

-- CreateIndex
CREATE INDEX "lab_critical_alerts_doctorStaffId_acknowledgedAt_idx" ON "lab_critical_alerts"("doctorStaffId", "acknowledgedAt");

-- CreateIndex
CREATE INDEX "radiology_services_hospitalId_isActive_idx" ON "radiology_services"("hospitalId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "radiology_services_hospitalId_code_key" ON "radiology_services"("hospitalId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "radiology_orders_orderNumber_key" ON "radiology_orders"("orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "radiology_orders_reportNumber_key" ON "radiology_orders"("reportNumber");

-- CreateIndex
CREATE INDEX "radiology_orders_hospitalId_status_idx" ON "radiology_orders"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "radiology_orders_hospitalId_modality_scheduledAt_idx" ON "radiology_orders"("hospitalId", "modality", "scheduledAt");

-- CreateIndex
CREATE INDEX "radiology_orders_patientId_idx" ON "radiology_orders"("patientId");

-- CreateIndex
CREATE INDEX "radiology_orders_visitId_idx" ON "radiology_orders"("visitId");

-- CreateIndex
CREATE UNIQUE INDEX "radiology_reports_orderId_version_key" ON "radiology_reports"("orderId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "radiology_attachments_storageKey_key" ON "radiology_attachments"("storageKey");

-- CreateIndex
CREATE INDEX "radiology_attachments_orderId_idx" ON "radiology_attachments"("orderId");

-- AddForeignKey
ALTER TABLE "lab_tests" ADD CONSTRAINT "lab_tests_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_parameters" ADD CONSTRAINT "lab_parameters_testId_fkey" FOREIGN KEY ("testId") REFERENCES "lab_tests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reference_ranges" ADD CONSTRAINT "lab_reference_ranges_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "lab_parameters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_packages" ADD CONSTRAINT "lab_packages_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_package_items" ADD CONSTRAINT "lab_package_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "lab_packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_package_items" ADD CONSTRAINT "lab_package_items_testId_fkey" FOREIGN KEY ("testId") REFERENCES "lab_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_orderedByStaffId_fkey" FOREIGN KEY ("orderedByStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_testId_fkey" FOREIGN KEY ("testId") REFERENCES "lab_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "lab_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "lab_samples"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_resultedById_fkey" FOREIGN KEY ("resultedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_releasedById_fkey" FOREIGN KEY ("releasedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_collectedById_fkey" FOREIGN KEY ("collectedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "lab_order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "lab_parameters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_verifications" ADD CONSTRAINT "lab_verifications_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "lab_order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_verifications" ADD CONSTRAINT "lab_verifications_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_critical_alerts" ADD CONSTRAINT "lab_critical_alerts_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_critical_alerts" ADD CONSTRAINT "lab_critical_alerts_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "lab_order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_critical_alerts" ADD CONSTRAINT "lab_critical_alerts_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_critical_alerts" ADD CONSTRAINT "lab_critical_alerts_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_critical_alerts" ADD CONSTRAINT "lab_critical_alerts_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_services" ADD CONSTRAINT "radiology_services_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "radiology_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_orderedByStaffId_fkey" FOREIGN KEY ("orderedByStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_technicianStaffId_fkey" FOREIGN KEY ("technicianStaffId") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_radiologistStaffId_fkey" FOREIGN KEY ("radiologistStaffId") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_orders" ADD CONSTRAINT "radiology_orders_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_reports" ADD CONSTRAINT "radiology_reports_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "radiology_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_reports" ADD CONSTRAINT "radiology_reports_authorStaffId_fkey" FOREIGN KEY ("authorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_reports" ADD CONSTRAINT "radiology_reports_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_attachments" ADD CONSTRAINT "radiology_attachments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "radiology_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "radiology_attachments" ADD CONSTRAINT "radiology_attachments_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written: rules Prisma cannot express (see docs/DATABASE_DESIGN.md) ─────────────

CREATE SEQUENCE lab_order_number_seq START 1;
CREATE SEQUENCE lab_sample_number_seq START 1;
CREATE SEQUENCE lab_report_number_seq START 1;
CREATE SEQUENCE radiology_order_number_seq START 1;
CREATE SEQUENCE radiology_report_number_seq START 1;

-- Catalogue sanity.
ALTER TABLE lab_tests ADD CONSTRAINT lab_tests_price_ck CHECK (price >= 0 AND "turnaroundHours" > 0);
ALTER TABLE lab_packages ADD CONSTRAINT lab_packages_price_ck CHECK (price >= 0);
ALTER TABLE radiology_services ADD CONSTRAINT radiology_services_ck CHECK (price >= 0 AND "durationMinutes" BETWEEN 5 AND 480);
ALTER TABLE lab_parameters ADD CONSTRAINT lab_parameters_ck CHECK (
  decimals BETWEEN 0 AND 4
  AND (("valueType" = 'OPTION') = (cardinality(options) > 0))
  AND "normalOptions" <@ options
);
ALTER TABLE lab_reference_ranges ADD CONSTRAINT lab_reference_ranges_ck CHECK (
  (low IS NULL OR high IS NULL OR low <= high)
  AND ("criticalLow" IS NULL OR low IS NULL OR "criticalLow" <= low)
  AND ("criticalHigh" IS NULL OR high IS NULL OR "criticalHigh" >= high)
  AND ("ageMinYears" IS NULL OR "ageMinYears" >= 0)
  AND ("ageMinYears" IS NULL OR "ageMaxYears" IS NULL OR "ageMinYears" < "ageMaxYears")
);

-- Orders and samples.
ALTER TABLE lab_order_items ADD CONSTRAINT lab_order_items_ck CHECK (
  "priceSnapshot" >= 0
  AND "resultVersion" >= 1
  AND ("releasedVersion" IS NULL OR "releasedVersion" BETWEEN 1 AND "resultVersion")
  AND (status <> 'CANCELLED' OR ("cancelledAt" IS NOT NULL AND "cancelReason" IS NOT NULL))
  AND (status NOT IN ('COLLECTED','RECEIVED') OR "sampleId" IS NOT NULL)
  AND (status <> 'RELEASED' OR "releasedVersion" = "resultVersion")
);
ALTER TABLE lab_samples ADD CONSTRAINT lab_samples_ck CHECK (
  (status <> 'REJECTED' OR ("rejectedAt" IS NOT NULL AND "rejectedById" IS NOT NULL AND length(trim("rejectionReason")) >= 5))
  AND (status <> 'RECEIVED' OR "receivedAt" IS NOT NULL)
);
ALTER TABLE lab_results ADD CONSTRAINT lab_results_ck CHECK (version >= 1 AND length(value) > 0);
ALTER TABLE lab_critical_alerts ADD CONSTRAINT lab_critical_alerts_ck CHECK (
  flag IN ('CRITICAL_LOW','CRITICAL_HIGH')
  AND (("acknowledgedAt" IS NULL) = ("acknowledgedById" IS NULL))
);
ALTER TABLE radiology_orders ADD CONSTRAINT radiology_orders_ck CHECK (
  "priceSnapshot" >= 0
  AND "reportVersion" >= 1
  AND ("releasedVersion" IS NULL OR "releasedVersion" BETWEEN 1 AND "reportVersion")
  AND (status <> 'CANCELLED' OR ("cancelledAt" IS NOT NULL AND "cancelReason" IS NOT NULL))
  AND (status NOT IN ('SCHEDULED') OR "scheduledAt" IS NOT NULL)
  AND (status <> 'VERIFIED' OR ("verifiedAt" IS NOT NULL AND "reportNumber" IS NOT NULL AND "releasedVersion" IS NOT NULL))
);
ALTER TABLE radiology_reports ADD CONSTRAINT radiology_reports_ck CHECK (
  version >= 1
  AND (status <> 'FINAL' OR ("verifiedById" IS NOT NULL AND "verifiedAt" IS NOT NULL AND length(trim(coalesce(impression, ''))) > 0))
  AND (version = 1 OR length(trim(coalesce("correctionReason", ''))) >= 5)
);
ALTER TABLE radiology_attachments ADD CONSTRAINT radiology_attachments_ck CHECK ("sizeBytes" > 0 AND length(sha256) = 64);

-- One open (not rejected) sample per order and specimen type at a time.
CREATE UNIQUE INDEX lab_samples_open_uq ON lab_samples ("orderId", lower("specimenType")) WHERE status <> 'REJECTED';

-- Verified results are frozen. Verification itself flips locked false → true in one statement.
CREATE OR REPLACE FUNCTION lab_results_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.locked THEN
    RAISE EXCEPTION 'verified laboratory results cannot be changed; issue a correction' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW."orderItemId" <> OLD."orderItemId" OR NEW."parameterId" <> OLD."parameterId" OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'a result cannot be moved to another test or version' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER lab_results_guard BEFORE UPDATE OR DELETE ON lab_results FOR EACH ROW EXECUTE FUNCTION lab_results_guard();

-- Verification history is append-only (function from the Phase 2 migration).
CREATE TRIGGER lab_verifications_append_only BEFORE UPDATE OR DELETE ON lab_verifications FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();

-- A final radiology report never changes; corrections are new versions.
CREATE OR REPLACE FUNCTION radiology_reports_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'FINAL' THEN
    RAISE EXCEPTION 'a final radiology report cannot be changed; issue a correction' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'radiology reports are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."orderId" <> OLD."orderId" OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'a report cannot be moved to another order or version' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER radiology_reports_guard BEFORE UPDATE OR DELETE ON radiology_reports FOR EACH ROW EXECUTE FUNCTION radiology_reports_guard();

-- Attachments are kept with the record: never deleted or edited (files may only be added).
CREATE TRIGGER radiology_attachments_append_only BEFORE UPDATE OR DELETE ON radiology_attachments FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();

-- Orders are never deleted; they are cancelled with a reason.
CREATE OR REPLACE FUNCTION reject_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER lab_orders_no_delete BEFORE DELETE ON lab_orders FOR EACH ROW EXECUTE FUNCTION reject_delete();
CREATE TRIGGER lab_order_items_no_delete BEFORE DELETE ON lab_order_items FOR EACH ROW EXECUTE FUNCTION reject_delete();
CREATE TRIGGER radiology_orders_no_delete BEFORE DELETE ON radiology_orders FOR EACH ROW EXECUTE FUNCTION reject_delete();
