-- CreateEnum
CREATE TYPE "StockTxnType" AS ENUM ('RECEIPT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'WRITE_OFF', 'DISPENSE', 'RETURN_IN', 'TRANSFER_OUT', 'TRANSFER_IN');

-- CreateEnum
CREATE TYPE "StockTransferStatus" AS ENUM ('REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DispensationStatus" AS ENUM ('QUEUED', 'READY', 'DISPENSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DispensationItemStatus" AS ENUM ('PENDING', 'READY', 'SHORT', 'UNAVAILABLE', 'SKIPPED', 'DISPENSED');

-- CreateEnum
CREATE TYPE "BillableCategory" AS ENUM ('CONSULTATION', 'LAB', 'RADIOLOGY', 'PHARMACY', 'PROCEDURE', 'ROOM', 'OTHER');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'FINALIZED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvoiceItemSource" AS ENUM ('CONSULTATION', 'LAB_TEST', 'RADIOLOGY', 'MEDICINE', 'SERVICE');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'OTHER');

-- CreateTable
CREATE TABLE "medicines" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "genericName" TEXT NOT NULL,
    "brandName" TEXT,
    "strength" TEXT,
    "form" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "manufacturer" TEXT,
    "hsnCode" TEXT,
    "sellingPrice" DECIMAL(12,2) NOT NULL,
    "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "reorderLevel" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "medicines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medicine_batches" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "medicineId" UUID NOT NULL,
    "batchNumber" TEXT NOT NULL,
    "expiryDate" DATE NOT NULL,
    "purchasePrice" DECIMAL(12,2) NOT NULL,
    "sellingPrice" DECIMAL(12,2) NOT NULL,
    "supplierId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medicine_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transactions" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "medicineId" UUID NOT NULL,
    "type" "StockTxnType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "reason" TEXT,
    "staffId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "grnNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "supplierInvoiceRef" TEXT,
    "notes" TEXT,
    "receivedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_items" (
    "id" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "purchasePrice" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "goods_receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL,
    "transferNumber" TEXT NOT NULL,
    "fromHospitalId" UUID NOT NULL,
    "fromWarehouseId" UUID NOT NULL,
    "toHospitalId" UUID NOT NULL,
    "toWarehouseId" UUID NOT NULL,
    "status" "StockTransferStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT,
    "requestedById" UUID NOT NULL,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" UUID,
    "approvedAt" TIMESTAMPTZ(3),
    "dispatchedById" UUID,
    "dispatchedAt" TIMESTAMPTZ(3),
    "receivedById" UUID,
    "receivedAt" TIMESTAMPTZ(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_items" (
    "id" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "medicineId" UUID NOT NULL,
    "sourceBatchId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "receivedBatchId" UUID,

    CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispensations" (
    "id" UUID NOT NULL,
    "dispenseNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID NOT NULL,
    "prescriptionId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "tokenDate" DATE NOT NULL,
    "tokenNumber" INTEGER NOT NULL,
    "status" "DispensationStatus" NOT NULL DEFAULT 'QUEUED',
    "createdById" UUID NOT NULL,
    "preparedById" UUID,
    "readyAt" TIMESTAMPTZ(3),
    "dispensedById" UUID,
    "dispensedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "dispensations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispensation_items" (
    "id" UUID NOT NULL,
    "dispensationId" UUID NOT NULL,
    "prescriptionItemId" UUID NOT NULL,
    "medicineId" UUID,
    "prescribedName" TEXT NOT NULL,
    "quantityRequested" INTEGER,
    "quantityReserved" INTEGER NOT NULL DEFAULT 0,
    "quantityDispensed" INTEGER NOT NULL DEFAULT 0,
    "status" "DispensationItemStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,

    CONSTRAINT "dispensation_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispensation_allocations" (
    "id" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "released" BOOLEAN NOT NULL DEFAULT false,
    "dispensed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "dispensation_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billable_services" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "BillableCategory" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "billable_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "visitId" UUID,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "amountPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "amountRefunded" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdById" UUID NOT NULL,
    "finalizedById" UUID,
    "finalizedAt" TIMESTAMPTZ(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_items" (
    "id" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "sourceType" "InvoiceItemSource" NOT NULL,
    "sourceId" TEXT,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "discountReason" TEXT,
    "discountApprovedById" UUID,
    "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(12,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashier_sessions" (
    "id" UUID NOT NULL,
    "hospitalId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "openedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openingFloat" DECIMAL(12,2) NOT NULL,
    "closedAt" TIMESTAMPTZ(3),
    "expectedCash" DECIMAL(12,2),
    "countedCash" DECIMAL(12,2),
    "variance" DECIMAL(12,2),
    "notes" TEXT,

    CONSTRAINT "cashier_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "cashierSessionId" UUID,
    "receivedById" UUID NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "refundNumber" TEXT NOT NULL,
    "hospitalId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "cashierSessionId" UUID,
    "processedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "medicines_hospitalId_genericName_idx" ON "medicines"("hospitalId", "genericName");

-- CreateIndex
CREATE UNIQUE INDEX "medicines_hospitalId_code_key" ON "medicines"("hospitalId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_hospitalId_name_key" ON "suppliers"("hospitalId", "name");

-- CreateIndex
CREATE INDEX "medicine_batches_hospitalId_expiryDate_idx" ON "medicine_batches"("hospitalId", "expiryDate");

-- CreateIndex
CREATE UNIQUE INDEX "medicine_batches_medicineId_batchNumber_key" ON "medicine_batches"("medicineId", "batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "stock_balances_warehouseId_batchId_key" ON "stock_balances"("warehouseId", "batchId");

-- CreateIndex
CREATE INDEX "stock_transactions_warehouseId_batchId_createdAt_idx" ON "stock_transactions"("warehouseId", "batchId", "createdAt");

-- CreateIndex
CREATE INDEX "stock_transactions_hospitalId_createdAt_idx" ON "stock_transactions"("hospitalId", "createdAt");

-- CreateIndex
CREATE INDEX "stock_transactions_referenceType_referenceId_idx" ON "stock_transactions"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_grnNumber_key" ON "goods_receipts"("grnNumber");

-- CreateIndex
CREATE INDEX "goods_receipts_hospitalId_createdAt_idx" ON "goods_receipts"("hospitalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_transferNumber_key" ON "stock_transfers"("transferNumber");

-- CreateIndex
CREATE INDEX "stock_transfers_fromHospitalId_status_idx" ON "stock_transfers"("fromHospitalId", "status");

-- CreateIndex
CREATE INDEX "stock_transfers_toHospitalId_status_idx" ON "stock_transfers"("toHospitalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_transferId_sourceBatchId_key" ON "stock_transfer_items"("transferId", "sourceBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "dispensations_dispenseNumber_key" ON "dispensations"("dispenseNumber");

-- CreateIndex
CREATE UNIQUE INDEX "dispensations_prescriptionId_key" ON "dispensations"("prescriptionId");

-- CreateIndex
CREATE INDEX "dispensations_hospitalId_status_createdAt_idx" ON "dispensations"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "dispensations_patientId_idx" ON "dispensations"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "dispensations_hospitalId_tokenDate_tokenNumber_key" ON "dispensations"("hospitalId", "tokenDate", "tokenNumber");

-- CreateIndex
CREATE UNIQUE INDEX "dispensation_items_dispensationId_prescriptionItemId_key" ON "dispensation_items"("dispensationId", "prescriptionItemId");

-- CreateIndex
CREATE INDEX "dispensation_allocations_itemId_idx" ON "dispensation_allocations"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "billable_services_hospitalId_code_key" ON "billable_services"("hospitalId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_invoiceNumber_key" ON "invoices"("invoiceNumber");

-- CreateIndex
CREATE INDEX "invoices_hospitalId_status_createdAt_idx" ON "invoices"("hospitalId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "invoices_patientId_idx" ON "invoices"("patientId");

-- CreateIndex
CREATE INDEX "invoices_visitId_idx" ON "invoices"("visitId");

-- CreateIndex
CREATE INDEX "invoice_items_invoiceId_idx" ON "invoice_items"("invoiceId");

-- CreateIndex
CREATE INDEX "cashier_sessions_hospitalId_openedAt_idx" ON "cashier_sessions"("hospitalId", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "payments_receiptNumber_key" ON "payments"("receiptNumber");

-- CreateIndex
CREATE INDEX "payments_invoiceId_idx" ON "payments"("invoiceId");

-- CreateIndex
CREATE INDEX "payments_hospitalId_receivedAt_idx" ON "payments"("hospitalId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "payments_hospitalId_idempotencyKey_key" ON "payments"("hospitalId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_refundNumber_key" ON "refunds"("refundNumber");

-- CreateIndex
CREATE INDEX "refunds_invoiceId_idx" ON "refunds"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_hospitalId_idempotencyKey_key" ON "refunds"("hospitalId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "medicines" ADD CONSTRAINT "medicines_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_batches" ADD CONSTRAINT "medicine_batches_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_batches" ADD CONSTRAINT "medicine_batches_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_batches" ADD CONSTRAINT "medicine_batches_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "medicine_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "medicine_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "goods_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "medicine_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_fromHospitalId_fkey" FOREIGN KEY ("fromHospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_toHospitalId_fkey" FOREIGN KEY ("toHospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_fromWarehouseId_fkey" FOREIGN KEY ("fromWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_toWarehouseId_fkey" FOREIGN KEY ("toWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_dispatchedById_fkey" FOREIGN KEY ("dispatchedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_sourceBatchId_fkey" FOREIGN KEY ("sourceBatchId") REFERENCES "medicine_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_receivedBatchId_fkey" FOREIGN KEY ("receivedBatchId") REFERENCES "medicine_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_preparedById_fkey" FOREIGN KEY ("preparedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensations" ADD CONSTRAINT "dispensations_dispensedById_fkey" FOREIGN KEY ("dispensedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensation_items" ADD CONSTRAINT "dispensation_items_dispensationId_fkey" FOREIGN KEY ("dispensationId") REFERENCES "dispensations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensation_items" ADD CONSTRAINT "dispensation_items_prescriptionItemId_fkey" FOREIGN KEY ("prescriptionItemId") REFERENCES "prescription_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensation_items" ADD CONSTRAINT "dispensation_items_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "medicines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensation_allocations" ADD CONSTRAINT "dispensation_allocations_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "dispensation_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispensation_allocations" ADD CONSTRAINT "dispensation_allocations_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "medicine_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billable_services" ADD CONSTRAINT "billable_services_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_discountApprovedById_fkey" FOREIGN KEY ("discountApprovedById") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_sessions" ADD CONSTRAINT "cashier_sessions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_sessions" ADD CONSTRAINT "cashier_sessions_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_cashierSessionId_fkey" FOREIGN KEY ("cashierSessionId") REFERENCES "cashier_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_cashierSessionId_fkey" FOREIGN KEY ("cashierSessionId") REFERENCES "cashier_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_processedById_fkey" FOREIGN KEY ("processedById") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────── Hand-written: readable-id sequences ───────────────
CREATE SEQUENCE goods_receipt_number_seq START 1;
CREATE SEQUENCE stock_transfer_number_seq START 1;
CREATE SEQUENCE pharmacy_token_seq START 1;
CREATE SEQUENCE invoice_number_seq START 1;
CREATE SEQUENCE receipt_number_seq START 1;
CREATE SEQUENCE refund_number_seq START 1;

-- ─────────────── Hand-written: CHECK constraints ───────────────
ALTER TABLE "medicines" ADD CONSTRAINT medicines_values_chk
  CHECK ("sellingPrice" >= 0 AND "taxRatePercent" BETWEEN 0 AND 100 AND "reorderLevel" >= 0);
ALTER TABLE "medicine_batches" ADD CONSTRAINT medicine_batches_values_chk
  CHECK ("purchasePrice" >= 0 AND "sellingPrice" >= 0 AND length(btrim("batchNumber")) > 0);
-- No negative stock, and never more reserved than held.
ALTER TABLE "stock_balances" ADD CONSTRAINT stock_balances_nonnegative_chk
  CHECK ("quantity" >= 0 AND "reserved" >= 0 AND "reserved" <= "quantity");
ALTER TABLE "stock_transactions" ADD CONSTRAINT stock_transactions_values_chk
  CHECK ("quantity" <> 0 AND "balanceAfter" >= 0
    AND (("type" IN ('RECEIPT','ADJUSTMENT_IN','RETURN_IN','TRANSFER_IN') AND "quantity" > 0)
      OR ("type" IN ('ADJUSTMENT_OUT','WRITE_OFF','DISPENSE','TRANSFER_OUT') AND "quantity" < 0))
    AND ("type" NOT IN ('ADJUSTMENT_IN','ADJUSTMENT_OUT','WRITE_OFF') OR length(btrim(coalesce("reason", ''))) >= 5));
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT goods_receipt_items_values_chk CHECK ("quantity" > 0 AND "purchasePrice" >= 0);
ALTER TABLE "stock_transfers" ADD CONSTRAINT stock_transfers_values_chk
  CHECK ("fromWarehouseId" <> "toWarehouseId"
    AND ("status" <> 'APPROVED' OR "approvedById" IS NOT NULL)
    AND ("status" NOT IN ('DISPATCHED','RECEIVED') OR "dispatchedById" IS NOT NULL)
    AND ("status" <> 'RECEIVED' OR "receivedById" IS NOT NULL)
    AND ("status" <> 'CANCELLED' OR length(btrim(coalesce("cancelReason", ''))) >= 5));
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT stock_transfer_items_qty_chk CHECK ("quantity" > 0);
ALTER TABLE "dispensations" ADD CONSTRAINT dispensations_values_chk
  CHECK ("tokenNumber" > 0
    AND ("status" <> 'DISPENSED' OR ("dispensedById" IS NOT NULL AND "dispensedAt" IS NOT NULL))
    AND ("status" <> 'CANCELLED' OR length(btrim(coalesce("cancelReason", ''))) >= 5));
ALTER TABLE "dispensation_items" ADD CONSTRAINT dispensation_items_values_chk
  CHECK ("quantityReserved" >= 0 AND "quantityDispensed" >= 0
    AND ("quantityRequested" IS NULL OR "quantityRequested" > 0));
ALTER TABLE "dispensation_allocations" ADD CONSTRAINT dispensation_allocations_values_chk
  CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND NOT ("released" AND "dispensed"));
ALTER TABLE "billable_services" ADD CONSTRAINT billable_services_values_chk
  CHECK ("price" >= 0 AND "taxRatePercent" BETWEEN 0 AND 100);
ALTER TABLE "invoices" ADD CONSTRAINT invoices_amounts_chk
  CHECK ("subtotal" >= 0 AND "discountTotal" >= 0 AND "taxTotal" >= 0 AND "total" >= 0
    AND "amountPaid" >= 0 AND "amountRefunded" >= 0 AND "amountRefunded" <= "amountPaid"
    AND "amountPaid" - "amountRefunded" <= "total"
    AND ("status" <> 'FINALIZED' OR ("finalizedById" IS NOT NULL AND "finalizedAt" IS NOT NULL))
    AND ("status" <> 'CANCELLED' OR length(btrim(coalesce("cancelReason", ''))) >= 5));
ALTER TABLE "invoice_items" ADD CONSTRAINT invoice_items_amounts_chk
  CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND "discount" >= 0 AND "taxAmount" >= 0 AND "lineTotal" >= 0
    AND "discount" <= "quantity" * "unitPrice"
    AND "taxRatePercent" BETWEEN 0 AND 100
    AND ("discount" = 0 OR (length(btrim(coalesce("discountReason", ''))) >= 5 AND "discountApprovedById" IS NOT NULL)));
ALTER TABLE "cashier_sessions" ADD CONSTRAINT cashier_sessions_values_chk
  CHECK ("openingFloat" >= 0 AND ("closedAt" IS NULL OR ("countedCash" IS NOT NULL AND "expectedCash" IS NOT NULL)));
ALTER TABLE "payments" ADD CONSTRAINT payments_values_chk
  CHECK ("amount" > 0 AND ("method" <> 'CASH' OR "cashierSessionId" IS NOT NULL)
    AND ("method" IN ('CASH') OR length(btrim(coalesce("reference", ''))) >= 3));
ALTER TABLE "refunds" ADD CONSTRAINT refunds_values_chk
  CHECK ("amount" > 0 AND length(btrim("reason")) >= 5 AND ("method" <> 'CASH' OR "cashierSessionId" IS NOT NULL));

-- ─────────────── Hand-written: partial unique indexes ───────────────
-- A billed record (lab test, scan, medicine, consultation) is on at most one live invoice.
CREATE UNIQUE INDEX invoice_items_source_uq ON "invoice_items" ("sourceType", "sourceId")
  WHERE "sourceId" IS NOT NULL AND "active" AND "sourceType" <> 'SERVICE';
-- One open cashier session per person per hospital.
CREATE UNIQUE INDEX cashier_sessions_open_uq ON "cashier_sessions" ("hospitalId", "staffId") WHERE "closedAt" IS NULL;
-- One draft invoice per visit at a time.
CREATE UNIQUE INDEX invoices_one_draft_per_visit_uq ON "invoices" ("visitId") WHERE "status" = 'DRAFT' AND "visitId" IS NOT NULL;

-- ─────────────── Hand-written: triggers ───────────────
CREATE TRIGGER stock_transactions_append_only BEFORE UPDATE OR DELETE ON "stock_transactions"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER refunds_append_only BEFORE UPDATE OR DELETE ON "refunds"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER goods_receipts_append_only BEFORE UPDATE OR DELETE ON "goods_receipts"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER goods_receipt_items_append_only BEFORE UPDATE OR DELETE ON "goods_receipt_items"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();

-- Batches carry the traceability chain; never deleted, and batch number/expiry never edited.
CREATE OR REPLACE FUNCTION medicine_batches_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'medicine batches cannot be deleted'; END IF;
  IF NEW."batchNumber" <> OLD."batchNumber" OR NEW."expiryDate" <> OLD."expiryDate" OR NEW."medicineId" <> OLD."medicineId" THEN
    RAISE EXCEPTION 'batch number, expiry and medicine cannot be changed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER medicine_batches_guard BEFORE UPDATE OR DELETE ON "medicine_batches"
  FOR EACH ROW EXECUTE FUNCTION medicine_batches_guard();

-- Finalized/cancelled invoices: amounts and lines are frozen; only payments/refunds totals and
-- cancellation may change, and a finalized invoice can be cancelled only when nothing is held.
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'finalized invoices cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'CANCELLED' THEN RAISE EXCEPTION 'a cancelled invoice cannot be changed'; END IF;
  IF OLD."status" = 'FINALIZED' THEN
    IF NEW."subtotal" <> OLD."subtotal" OR NEW."discountTotal" <> OLD."discountTotal" OR NEW."taxTotal" <> OLD."taxTotal"
       OR NEW."total" <> OLD."total" OR NEW."patientId" <> OLD."patientId" OR NEW."invoiceNumber" <> OLD."invoiceNumber" THEN
      RAISE EXCEPTION 'a finalized invoice cannot be changed';
    END IF;
    IF NEW."status" = 'DRAFT' THEN RAISE EXCEPTION 'a finalized invoice cannot return to draft'; END IF;
    IF NEW."status" = 'CANCELLED' AND NEW."amountPaid" - NEW."amountRefunded" <> 0 THEN
      RAISE EXCEPTION 'refund payments before cancelling a finalized invoice';
    END IF;
  END IF;
  IF OLD."status" = 'DRAFT' AND (NEW."amountPaid" <> 0 OR NEW."amountRefunded" <> 0) THEN
    RAISE EXCEPTION 'payments need a finalized invoice';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER invoices_guard BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION invoices_guard();

CREATE OR REPLACE FUNCTION invoice_items_guard() RETURNS trigger AS $$
DECLARE st "InvoiceStatus";
BEGIN
  SELECT "status" INTO st FROM "invoices" WHERE "id" = COALESCE(NEW."invoiceId", OLD."invoiceId");
  IF st <> 'DRAFT' THEN
    -- The only change allowed after finalizing: releasing the source when the invoice is cancelled.
    IF TG_OP = 'UPDATE' AND st IN ('FINALIZED', 'CANCELLED')
       AND OLD."active" AND NOT NEW."active"
       AND (to_jsonb(NEW) - 'active') = (to_jsonb(OLD) - 'active') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'lines of a finalized invoice cannot be changed';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER invoice_items_guard BEFORE INSERT OR UPDATE OR DELETE ON "invoice_items"
  FOR EACH ROW EXECUTE FUNCTION invoice_items_guard();

CREATE TRIGGER dispensations_no_delete BEFORE DELETE ON "dispensations" FOR EACH ROW EXECUTE FUNCTION reject_delete();
CREATE TRIGGER stock_transfers_no_delete BEFORE DELETE ON "stock_transfers" FOR EACH ROW EXECUTE FUNCTION reject_delete();
