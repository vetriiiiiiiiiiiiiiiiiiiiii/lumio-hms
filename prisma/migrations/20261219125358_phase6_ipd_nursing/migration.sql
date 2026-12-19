-- CreateEnum
CREATE TYPE "WardType" AS ENUM ('GENERAL', 'SEMI_PRIVATE', 'PRIVATE', 'ICU', 'HDU', 'NICU', 'MATERNITY', 'ISOLATION', 'OTHER');

-- CreateEnum
CREATE TYPE "BedStatus" AS ENUM ('AVAILABLE', 'OCCUPIED', 'CLEANING', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "AdmissionStatus" AS ENUM ('REQUESTED', 'ADMITTED', 'DISCHARGE_APPROVED', 'DISCHARGED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NursingNoteKind" AS ENUM ('NOTE', 'HANDOVER');

-- CreateEnum
CREATE TYPE "MedicationAdministrationStatus" AS ENUM ('ADMINISTERED', 'WITHHELD', 'MISSED');

-- CreateEnum
CREATE TYPE "DischargeSummaryStatus" AS ENUM ('DRAFT', 'FINAL');

-- AlterEnum
ALTER TYPE "InvoiceItemSource" ADD VALUE 'BED';

-- AlterEnum
ALTER TYPE "VisitType" ADD VALUE 'IPD';

-- DropIndex
DROP INDEX "visits_hospitalId_doctorStaffId_queueDate_tokenNumber_key";

-- CreateTable
CREATE TABLE "wards" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "WardType" NOT NULL DEFAULT 'GENERAL',
    "floor" TEXT,
    "dailyRate" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "beds" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "wardId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" "BedStatus" NOT NULL DEFAULT 'AVAILABLE',
    "statusChangedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "beds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admissions" (
    "id" UUID NOT NULL,
    "admissionNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "attendingDoctorStaffId" UUID NOT NULL,
    "sourceVisitId" UUID,
    "visitId" UUID,
    "status" "AdmissionStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "provisionalDiagnosis" TEXT,
    "requestedById" UUID NOT NULL,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "admittedById" UUID,
    "admittedAt" TIMESTAMPTZ(3),
    "dischargeApprovedById" UUID,
    "dischargeApprovedAt" TIMESTAMPTZ(3),
    "dischargedById" UUID,
    "dischargedAt" TIMESTAMPTZ(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bed_allocations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "bedId" UUID NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endAt" TIMESTAMPTZ(3),
    "dailyRate" DECIMAL(12,2) NOT NULL,
    "reason" TEXT,
    "allocatedById" UUID NOT NULL,
    "endedById" UUID,

    CONSTRAINT "bed_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nursing_assignments" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "nurseStaffId" UUID NOT NULL,
    "assignedById" UUID NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endAt" TIMESTAMPTZ(3),

    CONSTRAINT "nursing_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nursing_observations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "recordedById" UUID NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "temperatureC" DECIMAL(4,1),
    "pulse" INTEGER,
    "respiratoryRate" INTEGER,
    "systolic" INTEGER,
    "diastolic" INTEGER,
    "spo2" INTEGER,
    "painScore" INTEGER,
    "consciousness" TEXT,
    "intakeMl" INTEGER,
    "outputMl" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nursing_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nursing_notes" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "kind" "NursingNoteKind" NOT NULL DEFAULT 'NOTE',
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nursing_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medication_orders" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "orderedById" UUID NOT NULL,
    "medicineName" TEXT NOT NULL,
    "strength" TEXT,
    "dose" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "scheduleTimes" TEXT[],
    "asNeeded" BOOLEAN NOT NULL DEFAULT false,
    "instructions" TEXT,
    "startAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMPTZ(3),
    "stoppedById" UUID,
    "stopReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medication_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medication_administrations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "scheduledFor" TIMESTAMPTZ(3),
    "status" "MedicationAdministrationStatus" NOT NULL,
    "administeredAt" TIMESTAMPTZ(3),
    "reason" TEXT,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medication_administrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discharge_summaries" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "status" "DischargeSummaryStatus" NOT NULL DEFAULT 'DRAFT',
    "finalDiagnosis" TEXT NOT NULL,
    "courseInHospital" TEXT NOT NULL,
    "conditionAtDischarge" TEXT NOT NULL,
    "dischargeMedications" TEXT,
    "followUpInstructions" TEXT,
    "releasedToPatient" BOOLEAN NOT NULL DEFAULT false,
    "finalizedById" UUID,
    "finalizedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "discharge_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wards_hospitalId_code_key" ON "wards"("hospitalId", "code");

-- CreateIndex
CREATE INDEX "beds_hospitalId_status_idx" ON "beds"("hospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "beds_wardId_code_key" ON "beds"("wardId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "admissions_admissionNumber_key" ON "admissions"("admissionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "admissions_visitId_key" ON "admissions"("visitId");

-- CreateIndex
CREATE INDEX "admissions_hospitalId_status_idx" ON "admissions"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "admissions_patientId_idx" ON "admissions"("patientId");

-- CreateIndex
CREATE INDEX "bed_allocations_admissionId_idx" ON "bed_allocations"("admissionId");

-- CreateIndex
CREATE INDEX "bed_allocations_bedId_startAt_idx" ON "bed_allocations"("bedId", "startAt");

-- CreateIndex
CREATE INDEX "nursing_assignments_nurseStaffId_endAt_idx" ON "nursing_assignments"("nurseStaffId", "endAt");

-- CreateIndex
CREATE INDEX "nursing_assignments_admissionId_idx" ON "nursing_assignments"("admissionId");

-- CreateIndex
CREATE INDEX "nursing_observations_admissionId_recordedAt_idx" ON "nursing_observations"("admissionId", "recordedAt");

-- CreateIndex
CREATE INDEX "nursing_notes_admissionId_createdAt_idx" ON "nursing_notes"("admissionId", "createdAt");

-- CreateIndex
CREATE INDEX "medication_orders_admissionId_idx" ON "medication_orders"("admissionId");

-- CreateIndex
CREATE UNIQUE INDEX "medication_administrations_orderId_scheduledFor_key" ON "medication_administrations"("orderId", "scheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "discharge_summaries_admissionId_key" ON "discharge_summaries"("admissionId");

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beds" ADD CONSTRAINT "beds_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beds" ADD CONSTRAINT "beds_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_attendingDoctorStaffId_fkey" FOREIGN KEY ("attendingDoctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_sourceVisitId_fkey" FOREIGN KEY ("sourceVisitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_admittedById_fkey" FOREIGN KEY ("admittedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_dischargeApprovedById_fkey" FOREIGN KEY ("dischargeApprovedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_dischargedById_fkey" FOREIGN KEY ("dischargedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_bedId_fkey" FOREIGN KEY ("bedId") REFERENCES "beds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_allocatedById_fkey" FOREIGN KEY ("allocatedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_endedById_fkey" FOREIGN KEY ("endedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_assignments" ADD CONSTRAINT "nursing_assignments_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_assignments" ADD CONSTRAINT "nursing_assignments_nurseStaffId_fkey" FOREIGN KEY ("nurseStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_assignments" ADD CONSTRAINT "nursing_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_observations" ADD CONSTRAINT "nursing_observations_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_observations" ADD CONSTRAINT "nursing_observations_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_orderedById_fkey" FOREIGN KEY ("orderedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_stoppedById_fkey" FOREIGN KEY ("stoppedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "medication_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summaries" ADD CONSTRAINT "discharge_summaries_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summaries" ADD CONSTRAINT "discharge_summaries_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summaries" ADD CONSTRAINT "discharge_summaries_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── Hand-written constraints (Phase 6) ─────────────

-- OPD tokens stay unique per doctor and day; inpatient visits carry token 0 and are not in the queue.
CREATE UNIQUE INDEX "visits_opd_token_uq" ON "visits"("hospitalId", "doctorStaffId", "queueDate", "tokenNumber") WHERE "type" = 'OPD';

CREATE SEQUENCE IF NOT EXISTS admission_number_seq;

ALTER TABLE "wards" ADD CONSTRAINT "wards_rate_chk" CHECK ("dailyRate" >= 0);

-- A patient has at most one live admission per hospital.
CREATE UNIQUE INDEX "admissions_one_active_uq" ON "admissions"("hospitalId", "patientId")
  WHERE "status" IN ('REQUESTED', 'ADMITTED', 'DISCHARGE_APPROVED');
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_state_chk" CHECK (
  length(btrim("reason")) >= 3
  AND ("status" = 'REQUESTED' OR "status" = 'CANCELLED' OR ("admittedAt" IS NOT NULL AND "admittedById" IS NOT NULL AND "visitId" IS NOT NULL))
  AND ("status" NOT IN ('DISCHARGE_APPROVED', 'DISCHARGED') OR ("dischargeApprovedAt" IS NOT NULL AND "dischargeApprovedById" IS NOT NULL))
  AND ("status" <> 'DISCHARGED' OR ("dischargedAt" IS NOT NULL AND "dischargedById" IS NOT NULL))
  AND ("status" <> 'CANCELLED' OR ("cancelledAt" IS NOT NULL AND length(btrim(coalesce("cancelReason", ''))) >= 5))
);

-- Bed allocation: never two open stays in one bed, never two open beds for one admission,
-- and closed stays never overlap in time for the same bed.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE UNIQUE INDEX "bed_allocations_bed_open_uq" ON "bed_allocations"("bedId") WHERE "endAt" IS NULL;
CREATE UNIQUE INDEX "bed_allocations_admission_open_uq" ON "bed_allocations"("admissionId") WHERE "endAt" IS NULL;
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_time_chk" CHECK ("endAt" IS NULL OR "endAt" >= "startAt");
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_rate_chk" CHECK ("dailyRate" >= 0);
ALTER TABLE "bed_allocations" ADD CONSTRAINT "bed_allocations_no_overlap"
  EXCLUDE USING gist ("bedId" WITH =, tstzrange("startAt", coalesce("endAt", 'infinity'::timestamptz), '[)') WITH &&);

-- One open assignment per nurse and admission.
CREATE UNIQUE INDEX "nursing_assignments_open_uq" ON "nursing_assignments"("admissionId", "nurseStaffId") WHERE "endAt" IS NULL;
ALTER TABLE "nursing_assignments" ADD CONSTRAINT "nursing_assignments_time_chk" CHECK ("endAt" IS NULL OR "endAt" >= "startAt");

-- Observations: plausible ranges, and at least one value.
ALTER TABLE "nursing_observations" ADD CONSTRAINT "nursing_observations_values_chk" CHECK (
  ("temperatureC" IS NULL OR "temperatureC" BETWEEN 25 AND 45)
  AND ("pulse" IS NULL OR "pulse" BETWEEN 0 AND 300)
  AND ("respiratoryRate" IS NULL OR "respiratoryRate" BETWEEN 0 AND 100)
  AND ("systolic" IS NULL OR "systolic" BETWEEN 0 AND 300)
  AND ("diastolic" IS NULL OR "diastolic" BETWEEN 0 AND 250)
  AND ("spo2" IS NULL OR "spo2" BETWEEN 0 AND 100)
  AND ("painScore" IS NULL OR "painScore" BETWEEN 0 AND 10)
  AND ("intakeMl" IS NULL OR "intakeMl" BETWEEN 0 AND 20000)
  AND ("outputMl" IS NULL OR "outputMl" BETWEEN 0 AND 20000)
  AND num_nonnulls("temperatureC", "pulse", "respiratoryRate", "systolic", "diastolic", "spo2", "painScore", "consciousness", "intakeMl", "outputMl", "note") > 0
);
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_text_chk" CHECK (length(btrim("text")) >= 3);

-- Medication orders: a schedule or as-needed; stopping needs a reason.
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_schedule_chk" CHECK (
  ("asNeeded" OR cardinality("scheduleTimes") > 0)
  AND ("stoppedAt" IS NULL OR ("stoppedById" IS NOT NULL AND length(btrim(coalesce("stopReason", ''))) >= 3))
);
-- Administration: a given dose has a time; a withheld or missed dose has a reason.
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_chk" CHECK (
  ("status" = 'ADMINISTERED' AND "administeredAt" IS NOT NULL)
  OR ("status" IN ('WITHHELD', 'MISSED') AND length(btrim(coalesce("reason", ''))) >= 3)
);

-- Nursing records and the medication record are append-only.
CREATE TRIGGER nursing_observations_append_only BEFORE UPDATE OR DELETE ON "nursing_observations" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER nursing_notes_append_only BEFORE UPDATE OR DELETE ON "nursing_notes" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER medication_administrations_append_only BEFORE UPDATE OR DELETE ON "medication_administrations" FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER admissions_no_delete BEFORE DELETE ON "admissions" FOR EACH ROW EXECUTE FUNCTION reject_delete();
CREATE TRIGGER bed_allocations_no_delete BEFORE DELETE ON "bed_allocations" FOR EACH ROW EXECUTE FUNCTION reject_delete();
CREATE TRIGGER medication_orders_no_delete BEFORE DELETE ON "medication_orders" FOR EACH ROW EXECUTE FUNCTION reject_delete();

-- A closed bed allocation is history: it cannot be changed again.
CREATE OR REPLACE FUNCTION bed_allocations_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."endAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A closed bed allocation cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."bedId" <> OLD."bedId" OR NEW."admissionId" <> OLD."admissionId" OR NEW."startAt" <> OLD."startAt" OR NEW."dailyRate" <> OLD."dailyRate" THEN
    RAISE EXCEPTION 'Only the end of a bed allocation can be recorded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER bed_allocations_guard BEFORE UPDATE ON "bed_allocations" FOR EACH ROW EXECUTE FUNCTION bed_allocations_guard();

-- A stopped medication order stays stopped; the prescribed content never changes.
CREATE OR REPLACE FUNCTION medication_orders_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."stoppedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A stopped medication order cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."medicineName" <> OLD."medicineName" OR NEW."dose" <> OLD."dose" OR NEW."route" <> OLD."route" OR NEW."frequency" <> OLD."frequency"
     OR NEW."scheduleTimes" <> OLD."scheduleTimes" OR NEW."asNeeded" <> OLD."asNeeded" OR NEW."startAt" <> OLD."startAt" OR NEW."admissionId" <> OLD."admissionId" THEN
    RAISE EXCEPTION 'Medication orders cannot be edited; stop it and write a new one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER medication_orders_guard BEFORE UPDATE ON "medication_orders" FOR EACH ROW EXECUTE FUNCTION medication_orders_guard();

-- A final discharge summary is frozen (only release to the patient can still be switched on).
CREATE OR REPLACE FUNCTION discharge_summaries_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Discharge summaries are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'FINAL' AND (NEW."status" <> 'FINAL' OR NEW."finalDiagnosis" <> OLD."finalDiagnosis" OR NEW."courseInHospital" <> OLD."courseInHospital"
     OR NEW."conditionAtDischarge" <> OLD."conditionAtDischarge" OR NEW."dischargeMedications" IS DISTINCT FROM OLD."dischargeMedications"
     OR NEW."followUpInstructions" IS DISTINCT FROM OLD."followUpInstructions" OR NEW."finalizedAt" IS DISTINCT FROM OLD."finalizedAt"
     OR (OLD."releasedToPatient" AND NOT NEW."releasedToPatient")) THEN
    RAISE EXCEPTION 'A final discharge summary cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'FINAL' AND (NEW."finalizedAt" IS NULL OR NEW."finalizedById" IS NULL) THEN
    RAISE EXCEPTION 'A final discharge summary needs its signer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER discharge_summaries_guard BEFORE UPDATE OR DELETE ON "discharge_summaries" FOR EACH ROW EXECUTE FUNCTION discharge_summaries_guard();
