-- Row-level security: hospital isolation in the database itself (defence in depth).
-- The API sets lumio.hospital_ids (transaction-local) for every query of a hospital-scoped request:
--   unset or ''  → not restricted (patient self-service, platform, background jobs, migrations, seed)
--   '*'          → all hospitals (deliberate cross-hospital work: consented records, transfers, merges)
--   'id,id'      → only rows of those hospitals are visible and writable
-- Shared by design and NOT covered: allergies (safety), staff, user_roles, user_hospital_access,
-- support_access_grants, audit_logs, transactional_outbox, notifications, notification_templates,
-- patient_consents, patient_merge_requests. Superusers and BYPASSRLS roles skip RLS entirely, so the
-- application must connect as an ordinary role (FORCE makes the table owner subject to it too).

CREATE FUNCTION lumio_hospital_visible(h uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN coalesce(current_setting('lumio.hospital_ids', true), '') IN ('', '*') THEN true
    ELSE h = ANY (string_to_array(current_setting('lumio.hospital_ids', true), ',')::uuid[])
  END
$$;

ALTER TABLE "admissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admissions" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "admissions" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "appointment_slots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointment_slots" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "appointment_slots" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "appointments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "appointments" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "bed_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bed_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "bed_allocations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "beds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "beds" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "beds" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "billable_services" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billable_services" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "billable_services" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "cashier_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cashier_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "cashier_sessions" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "clinical_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clinical_notes" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "clinical_notes" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "consultations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consultations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "consultations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "counters" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "counters" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "departments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "departments" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "departments" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "diagnoses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "diagnoses" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "diagnoses" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "discharge_summaries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "discharge_summaries" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "discharge_summaries" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "dispensations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dispensations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "dispensations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "doctor_availability_exceptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doctor_availability_exceptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "doctor_availability_exceptions" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "doctor_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doctor_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "doctor_schedules" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "follow_ups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "follow_ups" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "follow_ups" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "goods_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "goods_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "goods_receipts" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "invoices" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_critical_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_critical_alerts" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_critical_alerts" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_orders" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_packages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_packages" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_packages" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_reports" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_samples" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_samples" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_samples" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "lab_tests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_tests" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "lab_tests" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "locations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "locations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "locations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "medical_history_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medical_history_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medical_history_entries" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "medication_administrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medication_administrations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medication_administrations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "medication_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medication_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medication_orders" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "medicine_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medicine_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medicine_batches" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "medicines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medicines" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medicines" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "nursing_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nursing_assignments" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "nursing_assignments" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "nursing_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nursing_notes" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "nursing_notes" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "nursing_observations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nursing_observations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "nursing_observations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "payments" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "prescriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "prescriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "prescriptions" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "radiology_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "radiology_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "radiology_orders" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "radiology_services" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "radiology_services" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "radiology_services" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "referrals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "referrals" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "referrals" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "refunds" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "stock_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_transactions" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "stock_transactions" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "visits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "visits" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "vitals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vitals" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "vitals" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "voice_agent_configurations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "voice_agent_configurations" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "voice_agent_configurations" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "voice_calls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "voice_calls" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "voice_calls" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "voice_faqs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "voice_faqs" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "voice_faqs" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "wards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "wards" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "wards" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
ALTER TABLE "warehouses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "warehouses" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "warehouses" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
