-- Where a medicine is kept in each store (rack, shelf, tray), so the pharmacist can find it at once.
CREATE TABLE "medicine_trays" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "medicineId" UUID NOT NULL,
    "location" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "medicine_trays_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "medicine_trays_warehouseId_medicineId_key" ON "medicine_trays"("warehouseId", "medicineId");
CREATE INDEX "medicine_trays_hospitalId_idx" ON "medicine_trays"("hospitalId");
ALTER TABLE "medicine_trays" ADD CONSTRAINT "medicine_trays_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "medicine_trays" ADD CONSTRAINT "medicine_trays_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "medicine_trays" ADD CONSTRAINT "medicine_trays_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Constraints Prisma cannot express.
ALTER TABLE "medicine_trays" ADD CONSTRAINT "medicine_trays_location_check" CHECK (length(btrim("location")) BETWEEN 1 AND 40);

ALTER TABLE "medicine_trays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "medicine_trays" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "medicine_trays" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
