-- The patient's own answers to the new-patient health questions (one row per patient, shared like allergies).
CREATE TABLE "patient_health_profiles" (
    "patientId" UUID NOT NULL,
    "bloodGroup" TEXT,
    "hasAllergies" TEXT,
    "allergies" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "conditions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "otherConditions" TEXT,
    "currentMedicines" TEXT,
    "pastSurgeries" TEXT,
    "familyHistory" TEXT,
    "pregnant" TEXT,
    "tobacco" TEXT,
    "alcohol" TEXT,
    "answeredVia" TEXT NOT NULL,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "patient_health_profiles_pkey" PRIMARY KEY ("patientId"),
    CONSTRAINT "patient_health_profiles_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_health_profiles_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "patient_health_profiles_via_chk" CHECK ("answeredVia" IN ('PATIENT', 'STAFF')),
    -- "No allergies" can never sit beside a list of allergies.
    CONSTRAINT "patient_health_profiles_allergies_chk" CHECK (cardinality("allergies") = 0 OR "hasAllergies" = 'YES')
);
