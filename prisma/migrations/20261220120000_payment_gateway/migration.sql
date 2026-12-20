-- CreateEnum
CREATE TYPE "GatewayPaymentStatus" AS ENUM ('CREATED', 'PAID', 'FAILED', 'NEEDS_REVIEW');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "gatewayPaymentId" UUID,
ALTER COLUMN "receivedById" DROP NOT NULL;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "gatewayRefundId" TEXT;

-- CreateTable
CREATE TABLE "gateway_payments" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'RAZORPAY',
    "providerOrderId" TEXT NOT NULL,
    "providerPaymentId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "status" "GatewayPaymentStatus" NOT NULL DEFAULT 'CREATED',
    "method" TEXT,
    "failureReason" TEXT,
    "createdByUserId" UUID NOT NULL,
    "paidAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gateway_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gateway_payments_providerOrderId_key" ON "gateway_payments"("providerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_payments_providerPaymentId_key" ON "gateway_payments"("providerPaymentId");

-- CreateIndex
CREATE INDEX "gateway_payments_invoiceId_idx" ON "gateway_payments"("invoiceId");

-- CreateIndex
CREATE INDEX "gateway_payments_hospitalId_status_createdAt_idx" ON "gateway_payments"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "payments_gatewayPaymentId_key" ON "payments"("gatewayPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_gatewayRefundId_key" ON "refunds"("gatewayRefundId");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_gatewayPaymentId_fkey" FOREIGN KEY ("gatewayPaymentId") REFERENCES "gateway_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A payment has a cashier, unless it came through the gateway.
ALTER TABLE "payments" ADD CONSTRAINT "payments_receiver_chk" CHECK ("receivedById" IS NOT NULL OR "gatewayPaymentId" IS NOT NULL);
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_paid_chk" CHECK ("status" <> 'PAID' OR ("providerPaymentId" IS NOT NULL AND "paidAt" IS NOT NULL));
-- Once paid (or flagged for review), an online payment is never reopened or changed.
CREATE FUNCTION gateway_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'gateway payments cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" IN ('PAID', 'NEEDS_REVIEW') AND (NEW."status" IS DISTINCT FROM OLD."status" OR NEW."providerPaymentId" IS DISTINCT FROM OLD."providerPaymentId") THEN
    RAISE EXCEPTION 'a paid online payment cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" OR NEW."providerOrderId" IS DISTINCT FROM OLD."providerOrderId" THEN
    RAISE EXCEPTION 'gateway payment details cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gateway_payments_guard BEFORE UPDATE OR DELETE ON "gateway_payments" FOR EACH ROW EXECUTE FUNCTION gateway_payments_guard();
ALTER TABLE "gateway_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gateway_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY hospital_isolation ON "gateway_payments" USING (lumio_hospital_visible("hospitalId")) WITH CHECK (lumio_hospital_visible("hospitalId"));
