-- CreateEnum
CREATE TYPE "ConsultationStatus" AS ENUM ('DRAFT', 'FINALIZED');

-- CreateEnum
CREATE TYPE "DiagnosisType" AS ENUM ('PROVISIONAL', 'FINAL', 'DIFFERENTIAL');

-- CreateEnum
CREATE TYPE "ClinicalRecordStatus" AS ENUM ('ACTIVE', 'RESOLVED', 'INACTIVE', 'ENTERED_IN_ERROR');

-- CreateEnum
CREATE TYPE "AllergyCategory" AS ENUM ('DRUG', 'FOOD', 'ENVIRONMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "AllergySeverity" AS ENUM ('MILD', 'MODERATE', 'SEVERE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MedicalHistoryType" AS ENUM ('CONDITION', 'SURGERY', 'FAMILY', 'SOCIAL', 'MEDICATION');

-- CreateEnum
CREATE TYPE "PrescriptionStatus" AS ENUM ('DRAFT', 'FINALIZED', 'SUPERSEDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MedicineTiming" AS ENUM ('BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'ANY');

-- CreateEnum
CREATE TYPE "FollowUpStatus" AS ENUM ('PLANNED', 'BOOKED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('OPEN', 'ACCEPTED', 'COMPLETED', 'DECLINED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReferralUrgency" AS ENUM ('ROUTINE', 'URGENT');

-- CreateTable
CREATE TABLE "consultations" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "status" "ConsultationStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "chiefComplaint" TEXT,
    "historyOfPresentIllness" TEXT,
    "pastHistory" TEXT,
    "examinationFindings" TEXT,
    "assessment" TEXT,
    "plan" TEXT,
    "followUpInstructions" TEXT,
    "releasedToPatient" BOOLEAN NOT NULL DEFAULT true,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalizedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "consultations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_versions" (
    "id" UUID NOT NULL,
    "consultationId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vitals" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID,
    "recordedById" UUID NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "temperatureC" DECIMAL(4,1),
    "pulseBpm" INTEGER,
    "respiratoryRate" INTEGER,
    "systolicMmHg" INTEGER,
    "diastolicMmHg" INTEGER,
    "spo2Percent" INTEGER,
    "weightKg" DECIMAL(5,2),
    "heightCm" DECIMAL(5,1),
    "bloodGlucoseMgDl" INTEGER,
    "painScore" INTEGER,
    "notes" TEXT,
    "enteredInError" BOOLEAN NOT NULL DEFAULT false,
    "errorReason" TEXT,
    "errorMarkedById" UUID,
    "errorMarkedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vitals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnoses" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "consultationId" UUID NOT NULL,
    "icdCode" TEXT,
    "description" TEXT NOT NULL,
    "type" "DiagnosisType" NOT NULL DEFAULT 'PROVISIONAL',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "status" "ClinicalRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "diagnoses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allergies" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "allergen" TEXT NOT NULL,
    "category" "AllergyCategory" NOT NULL,
    "reaction" TEXT,
    "severity" "AllergySeverity" NOT NULL DEFAULT 'UNKNOWN',
    "status" "ClinicalRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "allergies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_history_entries" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "type" "MedicalHistoryType" NOT NULL,
    "description" TEXT NOT NULL,
    "since" TEXT,
    "status" "ClinicalRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "medical_history_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_notes" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "authorStaffId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "addendumToId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinical_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescriptions" (
    "id" UUID NOT NULL,
    "prescriptionNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "consultationId" UUID NOT NULL,
    "prescriberStaffId" UUID NOT NULL,
    "status" "PrescriptionStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "supersedesId" UUID,
    "notes" TEXT,
    "finalizedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prescriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescription_items" (
    "id" UUID NOT NULL,
    "prescriptionId" UUID NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "medicineName" TEXT NOT NULL,
    "strength" TEXT,
    "form" TEXT,
    "dose" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "durationDays" INTEGER,
    "quantity" DECIMAL(10,2),
    "timing" "MedicineTiming" NOT NULL DEFAULT 'ANY',
    "instructions" TEXT,

    CONSTRAINT "prescription_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "follow_ups" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "recommendedDate" DATE NOT NULL,
    "notes" TEXT,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'PLANNED',
    "appointmentId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "fromDoctorStaffId" UUID NOT NULL,
    "toDepartmentId" UUID,
    "toDoctorStaffId" UUID,
    "externalFacility" TEXT,
    "reason" TEXT NOT NULL,
    "urgency" "ReferralUrgency" NOT NULL DEFAULT 'ROUTINE',
    "status" "ReferralStatus" NOT NULL DEFAULT 'OPEN',
    "responseNote" TEXT,
    "respondedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "consultations_visitId_key" ON "consultations"("visitId");

-- CreateIndex
CREATE INDEX "consultations_patientId_idx" ON "consultations"("patientId");

-- CreateIndex
CREATE INDEX "consultations_hospitalId_doctorStaffId_status_idx" ON "consultations"("hospitalId", "doctorStaffId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "consultation_versions_consultationId_version_key" ON "consultation_versions"("consultationId", "version");

-- CreateIndex
CREATE INDEX "vitals_patientId_recordedAt_idx" ON "vitals"("patientId", "recordedAt");

-- CreateIndex
CREATE INDEX "vitals_visitId_idx" ON "vitals"("visitId");

-- CreateIndex
CREATE INDEX "diagnoses_patientId_idx" ON "diagnoses"("patientId");

-- CreateIndex
CREATE INDEX "diagnoses_consultationId_idx" ON "diagnoses"("consultationId");

-- CreateIndex
CREATE INDEX "allergies_patientId_status_idx" ON "allergies"("patientId", "status");

-- CreateIndex
CREATE INDEX "medical_history_entries_patientId_type_idx" ON "medical_history_entries"("patientId", "type");

-- CreateIndex
CREATE INDEX "clinical_notes_visitId_idx" ON "clinical_notes"("visitId");

-- CreateIndex
CREATE UNIQUE INDEX "prescriptions_prescriptionNumber_key" ON "prescriptions"("prescriptionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "prescriptions_supersedesId_key" ON "prescriptions"("supersedesId");

-- CreateIndex
CREATE INDEX "prescriptions_patientId_idx" ON "prescriptions"("patientId");

-- CreateIndex
CREATE INDEX "prescriptions_hospitalId_status_idx" ON "prescriptions"("hospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "prescription_items_prescriptionId_sortOrder_key" ON "prescription_items"("prescriptionId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "follow_ups_appointmentId_key" ON "follow_ups"("appointmentId");

-- CreateIndex
CREATE INDEX "follow_ups_hospitalId_status_recommendedDate_idx" ON "follow_ups"("hospitalId", "status", "recommendedDate");

-- CreateIndex
CREATE INDEX "follow_ups_patientId_idx" ON "follow_ups"("patientId");

-- CreateIndex
CREATE INDEX "referrals_hospitalId_status_idx" ON "referrals"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "referrals_toDoctorStaffId_status_idx" ON "referrals"("toDoctorStaffId", "status");

-- AddForeignKey
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_versions" ADD CONSTRAINT "consultation_versions_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_versions" ADD CONSTRAINT "consultation_versions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vitals" ADD CONSTRAINT "vitals_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vitals" ADD CONSTRAINT "vitals_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vitals" ADD CONSTRAINT "vitals_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vitals" ADD CONSTRAINT "vitals_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vitals" ADD CONSTRAINT "vitals_errorMarkedById_fkey" FOREIGN KEY ("errorMarkedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allergies" ADD CONSTRAINT "allergies_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allergies" ADD CONSTRAINT "allergies_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allergies" ADD CONSTRAINT "allergies_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_history_entries" ADD CONSTRAINT "medical_history_entries_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_history_entries" ADD CONSTRAINT "medical_history_entries_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_history_entries" ADD CONSTRAINT "medical_history_entries_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_authorStaffId_fkey" FOREIGN KEY ("authorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_addendumToId_fkey" FOREIGN KEY ("addendumToId") REFERENCES "clinical_notes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_prescriberStaffId_fkey" FOREIGN KEY ("prescriberStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "prescriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_fromDoctorStaffId_fkey" FOREIGN KEY ("fromDoctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_toDoctorStaffId_fkey" FOREIGN KEY ("toDoctorStaffId") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_toDepartmentId_fkey" FOREIGN KEY ("toDepartmentId") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── Hand-written constraints (see docs/DATABASE_DESIGN.md, Phase 3) ─────────────

CREATE SEQUENCE prescription_number_seq START 1;

-- Physiologically plausible ranges. Anything outside is a typing error, not a reading.
ALTER TABLE vitals
  ADD CONSTRAINT vitals_temperature_chk CHECK ("temperatureC" IS NULL OR "temperatureC" BETWEEN 25 AND 45),
  ADD CONSTRAINT vitals_pulse_chk CHECK ("pulseBpm" IS NULL OR "pulseBpm" BETWEEN 20 AND 250),
  ADD CONSTRAINT vitals_rr_chk CHECK ("respiratoryRate" IS NULL OR "respiratoryRate" BETWEEN 4 AND 80),
  ADD CONSTRAINT vitals_bp_chk CHECK (
    ("systolicMmHg" IS NULL AND "diastolicMmHg" IS NULL)
    OR ("systolicMmHg" BETWEEN 50 AND 300 AND "diastolicMmHg" BETWEEN 20 AND 200 AND "systolicMmHg" > "diastolicMmHg")
  ),
  ADD CONSTRAINT vitals_spo2_chk CHECK ("spo2Percent" IS NULL OR "spo2Percent" BETWEEN 40 AND 100),
  ADD CONSTRAINT vitals_weight_chk CHECK ("weightKg" IS NULL OR "weightKg" BETWEEN 0.3 AND 400),
  ADD CONSTRAINT vitals_height_chk CHECK ("heightCm" IS NULL OR "heightCm" BETWEEN 20 AND 260),
  ADD CONSTRAINT vitals_glucose_chk CHECK ("bloodGlucoseMgDl" IS NULL OR "bloodGlucoseMgDl" BETWEEN 10 AND 1000),
  ADD CONSTRAINT vitals_pain_chk CHECK ("painScore" IS NULL OR "painScore" BETWEEN 0 AND 10),
  ADD CONSTRAINT vitals_error_chk CHECK (NOT "enteredInError" OR ("errorReason" IS NOT NULL AND "errorMarkedById" IS NOT NULL));

ALTER TABLE consultations ADD CONSTRAINT consultations_version_chk CHECK ("version" >= 1);
ALTER TABLE consultations ADD CONSTRAINT consultations_finalized_chk CHECK ((status = 'FINALIZED') = ("finalizedAt" IS NOT NULL));
ALTER TABLE prescriptions ADD CONSTRAINT prescriptions_finalized_chk CHECK (status = 'DRAFT' OR "finalizedAt" IS NOT NULL OR status = 'CANCELLED');
ALTER TABLE prescriptions ADD CONSTRAINT prescriptions_cancel_chk CHECK (status <> 'CANCELLED' OR "cancelReason" IS NOT NULL);
ALTER TABLE prescription_items ADD CONSTRAINT prescription_items_duration_chk CHECK ("durationDays" IS NULL OR "durationDays" BETWEEN 1 AND 3650);
ALTER TABLE prescription_items ADD CONSTRAINT prescription_items_quantity_chk CHECK ("quantity" IS NULL OR "quantity" > 0);
ALTER TABLE referrals ADD CONSTRAINT referrals_target_chk CHECK ("toDepartmentId" IS NOT NULL OR "toDoctorStaffId" IS NOT NULL OR "externalFacility" IS NOT NULL);
ALTER TABLE diagnoses ADD CONSTRAINT diagnoses_error_chk CHECK (status <> 'ENTERED_IN_ERROR' OR "statusReason" IS NOT NULL);
ALTER TABLE allergies ADD CONSTRAINT allergies_error_chk CHECK (status <> 'ENTERED_IN_ERROR' OR "statusReason" IS NOT NULL);
-- At most one primary, active diagnosis per consultation.
CREATE UNIQUE INDEX diagnoses_primary_uq ON diagnoses ("consultationId") WHERE "isPrimary" AND status <> 'ENTERED_IN_ERROR';
-- One active allergy entry per allergen per patient (case-insensitive).
CREATE UNIQUE INDEX allergies_active_uq ON allergies ("patientId", lower(allergen)) WHERE status = 'ACTIVE';
-- One open follow-up per visit.
CREATE UNIQUE INDEX follow_ups_open_uq ON follow_ups ("visitId") WHERE status IN ('PLANNED', 'BOOKED');

-- Append-only history (function from the Phase 2 migration).
CREATE TRIGGER consultation_versions_append_only BEFORE UPDATE OR DELETE ON consultation_versions
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER clinical_notes_append_only BEFORE UPDATE OR DELETE ON clinical_notes
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();

-- Vitals: only the entered-in-error marking may change; nothing may be deleted.
CREATE OR REPLACE FUNCTION vitals_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vitals are never deleted; mark them entered in error' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."enteredInError" OR (to_jsonb(NEW) - ARRAY['enteredInError','errorReason','errorMarkedById','errorMarkedAt'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['enteredInError','errorReason','errorMarkedById','errorMarkedAt']) THEN
    RAISE EXCEPTION 'vital readings cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER vitals_guard BEFORE UPDATE OR DELETE ON vitals FOR EACH ROW EXECUTE FUNCTION vitals_guard();

-- A finalized consultation changes only by amendment: content changes must bump the version.
CREATE OR REPLACE FUNCTION consultations_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'consultations are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'FINALIZED' THEN
    IF NEW.status <> 'FINALIZED' THEN
      RAISE EXCEPTION 'a finalized consultation cannot return to draft' USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['version','updatedAt','releasedToPatient']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['version','updatedAt','releasedToPatient'])
       AND NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'changing a finalized consultation needs an amendment (new version)' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER consultations_guard BEFORE UPDATE OR DELETE ON consultations FOR EACH ROW EXECUTE FUNCTION consultations_guard();

-- A finalized prescription is immutable except for moving to SUPERSEDED or CANCELLED.
CREATE OR REPLACE FUNCTION prescriptions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'only draft prescriptions can be deleted' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('SUPERSEDED', 'CANCELLED') THEN
    RAISE EXCEPTION 'this prescription is closed' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'FINALIZED' THEN
    IF NEW.status NOT IN ('SUPERSEDED', 'CANCELLED')
       OR (to_jsonb(NEW) - ARRAY['status','cancelledAt','cancelReason','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','cancelledAt','cancelReason','updatedAt']) THEN
      RAISE EXCEPTION 'a finalized prescription cannot be changed; create a revision' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER prescriptions_guard BEFORE UPDATE OR DELETE ON prescriptions FOR EACH ROW EXECUTE FUNCTION prescriptions_guard();

CREATE OR REPLACE FUNCTION prescription_items_guard() RETURNS trigger AS $$
DECLARE s "PrescriptionStatus";
BEGIN
  SELECT status INTO s FROM prescriptions WHERE id = COALESCE(NEW."prescriptionId", OLD."prescriptionId");
  -- s is NULL while the parent draft itself is being deleted (cascade).
  IF s IS NOT NULL AND s <> 'DRAFT' THEN
    RAISE EXCEPTION 'items of a finalized prescription cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER prescription_items_guard BEFORE INSERT OR UPDATE OR DELETE ON prescription_items
  FOR EACH ROW EXECUTE FUNCTION prescription_items_guard();
