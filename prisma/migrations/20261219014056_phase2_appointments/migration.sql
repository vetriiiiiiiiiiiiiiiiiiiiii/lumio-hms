-- CreateEnum
CREATE TYPE "AppointmentSource" AS ENUM ('WEB', 'PHONE', 'WALK_IN', 'STAFF', 'AI_CALL');

-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED');

-- CreateEnum
CREATE TYPE "SlotHoldStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AvailabilityExceptionType" AS ENUM ('UNAVAILABLE', 'EXTRA_HOURS');

-- CreateEnum
CREATE TYPE "VisitType" AS ENUM ('OPD');

-- CreateEnum
CREATE TYPE "VisitStatus" AS ENUM ('OPEN', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MergeRequestStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "doctor_schedules" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "slotMinutes" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "doctor_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doctor_availability_exceptions" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "type" "AvailabilityExceptionType" NOT NULL,
    "startMinute" INTEGER,
    "endMinute" INTEGER,
    "departmentId" UUID,
    "slotMinutes" INTEGER,
    "capacity" INTEGER,
    "reason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_availability_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_slots" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "capacity" INTEGER NOT NULL,
    "bookedCount" INTEGER NOT NULL DEFAULT 0,
    "heldCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_slot_holds" (
    "id" UUID NOT NULL,
    "slotId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "createdById" UUID,
    "status" "SlotHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_slot_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "appointmentNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "slotId" UUID,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "source" "AppointmentSource" NOT NULL,
    "status" "AppointmentStatus" NOT NULL,
    "reason" TEXT,
    "notes" TEXT,
    "bookedById" UUID,
    "rescheduledFromId" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "checkedInAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_status_history" (
    "id" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "fromStatus" "AppointmentStatus",
    "toStatus" "AppointmentStatus" NOT NULL,
    "reason" TEXT,
    "changedById" UUID,
    "actorType" "ActorType" NOT NULL DEFAULT 'USER',
    "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visits" (
    "id" UUID NOT NULL,
    "visitNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "doctorStaffId" UUID NOT NULL,
    "appointmentId" UUID,
    "type" "VisitType" NOT NULL DEFAULT 'OPD',
    "status" "VisitStatus" NOT NULL DEFAULT 'OPEN',
    "queueDate" DATE NOT NULL,
    "tokenNumber" INTEGER NOT NULL,
    "checkedInAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedInById" UUID,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_merge_requests" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "survivingPatientId" UUID NOT NULL,
    "mergedPatientId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "MergeRequestStatus" NOT NULL DEFAULT 'REQUESTED',
    "requestedById" UUID NOT NULL,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_merge_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "doctor_schedules_hospitalId_doctorStaffId_dayOfWeek_idx" ON "doctor_schedules"("hospitalId", "doctorStaffId", "dayOfWeek");

-- CreateIndex
CREATE INDEX "doctor_availability_exceptions_hospitalId_doctorStaffId_dat_idx" ON "doctor_availability_exceptions"("hospitalId", "doctorStaffId", "date");

-- CreateIndex
CREATE INDEX "appointment_slots_hospitalId_startAt_idx" ON "appointment_slots"("hospitalId", "startAt");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_slots_doctorStaffId_startAt_key" ON "appointment_slots"("doctorStaffId", "startAt");

-- CreateIndex
CREATE INDEX "appointment_slot_holds_status_expiresAt_idx" ON "appointment_slot_holds"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "appointment_slot_holds_patientId_idx" ON "appointment_slot_holds"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_appointmentNumber_key" ON "appointments"("appointmentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_rescheduledFromId_key" ON "appointments"("rescheduledFromId");

-- CreateIndex
CREATE INDEX "appointments_hospitalId_startAt_idx" ON "appointments"("hospitalId", "startAt");

-- CreateIndex
CREATE INDEX "appointments_hospitalId_doctorStaffId_startAt_idx" ON "appointments"("hospitalId", "doctorStaffId", "startAt");

-- CreateIndex
CREATE INDEX "appointments_patientId_startAt_idx" ON "appointments"("patientId", "startAt");

-- CreateIndex
CREATE INDEX "appointments_hospitalId_status_idx" ON "appointments"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "appointment_status_history_appointmentId_changedAt_idx" ON "appointment_status_history"("appointmentId", "changedAt");

-- CreateIndex
CREATE UNIQUE INDEX "visits_visitNumber_key" ON "visits"("visitNumber");

-- CreateIndex
CREATE UNIQUE INDEX "visits_appointmentId_key" ON "visits"("appointmentId");

-- CreateIndex
CREATE INDEX "visits_hospitalId_queueDate_idx" ON "visits"("hospitalId", "queueDate");

-- CreateIndex
CREATE INDEX "visits_patientId_idx" ON "visits"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "visits_hospitalId_doctorStaffId_queueDate_tokenNumber_key" ON "visits"("hospitalId", "doctorStaffId", "queueDate", "tokenNumber");

-- CreateIndex
CREATE INDEX "patient_merge_requests_hospitalId_status_idx" ON "patient_merge_requests"("hospitalId", "status");

-- AddForeignKey
ALTER TABLE "doctor_schedules" ADD CONSTRAINT "doctor_schedules_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_schedules" ADD CONSTRAINT "doctor_schedules_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_schedules" ADD CONSTRAINT "doctor_schedules_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_availability_exceptions" ADD CONSTRAINT "doctor_availability_exceptions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_availability_exceptions" ADD CONSTRAINT "doctor_availability_exceptions_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_slots" ADD CONSTRAINT "appointment_slots_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_slots" ADD CONSTRAINT "appointment_slots_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_slot_holds" ADD CONSTRAINT "appointment_slot_holds_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "appointment_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_slot_holds" ADD CONSTRAINT "appointment_slot_holds_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "appointment_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_rescheduledFromId_fkey" FOREIGN KEY ("rescheduledFromId") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_status_history" ADD CONSTRAINT "appointment_status_history_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_doctorStaffId_fkey" FOREIGN KEY ("doctorStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_merge_requests" ADD CONSTRAINT "patient_merge_requests_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_merge_requests" ADD CONSTRAINT "patient_merge_requests_survivingPatientId_fkey" FOREIGN KEY ("survivingPatientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_merge_requests" ADD CONSTRAINT "patient_merge_requests_mergedPatientId_fkey" FOREIGN KEY ("mergedPatientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────── Hand-written constraints (see docs/DATABASE_DESIGN.md §Phase 2) ─────────

CREATE SEQUENCE appointment_number_seq START 1;
CREATE SEQUENCE visit_number_seq START 1;

ALTER TABLE doctor_schedules
  ADD CONSTRAINT doctor_schedules_day_chk CHECK ("dayOfWeek" BETWEEN 0 AND 6),
  ADD CONSTRAINT doctor_schedules_minutes_chk CHECK ("startMinute" >= 0 AND "endMinute" <= 1440 AND "startMinute" < "endMinute"),
  ADD CONSTRAINT doctor_schedules_slot_chk CHECK ("slotMinutes" BETWEEN 5 AND 240),
  ADD CONSTRAINT doctor_schedules_capacity_chk CHECK ("capacity" BETWEEN 1 AND 100),
  ADD CONSTRAINT doctor_schedules_validity_chk CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");

ALTER TABLE doctor_availability_exceptions
  ADD CONSTRAINT dae_minutes_chk CHECK (
    ("startMinute" IS NULL AND "endMinute" IS NULL)
    OR ("startMinute" >= 0 AND "endMinute" <= 1440 AND "startMinute" < "endMinute")),
  ADD CONSTRAINT dae_extra_chk CHECK (
    type <> 'EXTRA_HOURS' OR ("startMinute" IS NOT NULL AND "departmentId" IS NOT NULL AND "slotMinutes" BETWEEN 5 AND 240 AND "capacity" BETWEEN 1 AND 100));

-- The core double-booking guarantee: a slot can never hold more bookings + holds than its capacity.
ALTER TABLE appointment_slots
  ADD CONSTRAINT appointment_slots_counts_chk CHECK ("bookedCount" >= 0 AND "heldCount" >= 0 AND "bookedCount" + "heldCount" <= "capacity"),
  ADD CONSTRAINT appointment_slots_time_chk CHECK ("endAt" > "startAt");

-- A patient cannot hold or book the same slot twice.
CREATE UNIQUE INDEX appointment_slot_holds_active_uq ON appointment_slot_holds ("slotId", "patientId") WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX appointments_patient_slot_active_uq ON appointments ("slotId", "patientId")
  WHERE "slotId" IS NOT NULL AND status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED');

ALTER TABLE appointments ADD CONSTRAINT appointments_time_chk CHECK ("endAt" > "startAt");
ALTER TABLE visits ADD CONSTRAINT visits_token_chk CHECK ("tokenNumber" >= 1);

ALTER TABLE patient_merge_requests ADD CONSTRAINT patient_merge_requests_distinct_chk CHECK ("survivingPatientId" <> "mergedPatientId");
CREATE UNIQUE INDEX patient_merge_requests_open_uq ON patient_merge_requests ("mergedPatientId") WHERE status = 'REQUESTED';

-- Status history is append-only, like the audit log.
CREATE OR REPLACE FUNCTION append_only_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER appointment_status_history_append_only BEFORE UPDATE OR DELETE ON appointment_status_history
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
