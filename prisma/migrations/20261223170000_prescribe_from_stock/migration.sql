-- The pharmacy catalogue medicine the doctor picked, if any; the name on the prescription stays the record.
ALTER TABLE "prescription_items" ADD COLUMN "medicineId" UUID;
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "prescription_items_medicineId_idx" ON "prescription_items"("medicineId");
