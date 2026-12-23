-- Who has already been emailed about a batch reaching 90 days, 30 days or its expiry date (one email per person and stage).
CREATE TABLE "stock_expiry_alerts" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_expiry_alerts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_expiry_alerts_batchId_userId_stage_key" ON "stock_expiry_alerts"("batchId", "userId", "stage");
CREATE INDEX "stock_expiry_alerts_hospitalId_sentAt_idx" ON "stock_expiry_alerts"("hospitalId", "sentAt");
ALTER TABLE "stock_expiry_alerts" ADD CONSTRAINT "stock_expiry_alerts_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_expiry_alerts" ADD CONSTRAINT "stock_expiry_alerts_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "medicine_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_expiry_alerts" ADD CONSTRAINT "stock_expiry_alerts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Constraints Prisma cannot express.
ALTER TABLE "stock_expiry_alerts" ADD CONSTRAINT "stock_expiry_alerts_stage_check" CHECK ("stage" IN ('DAYS_90', 'DAYS_30', 'EXPIRED'));

ALTER TABLE "stock_expiry_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_expiry_alerts" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "stock_expiry_alerts" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
