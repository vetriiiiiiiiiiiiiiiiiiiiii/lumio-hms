-- Suppliers are per hospital too (missed in the first row-level security migration).
ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "suppliers" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "suppliers" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
