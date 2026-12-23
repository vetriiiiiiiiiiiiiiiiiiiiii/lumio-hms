import { Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  cancelDispensationSchema,
  createDispensationSchema,
  dispenseSchema,
  expiryQuerySchema,
  formularyQuerySchema,
  medicineTraySchema,
  goodsReceiptSchema,
  ledgerQuerySchema,
  medicineQuerySchema,
  medicineSchema,
  medicineUpdateSchema,
  pharmacyQueueQuerySchema,
  prepareDispensationSchema,
  stockAdjustmentSchema,
  stockQuerySchema,
  stockTransferSchema,
  supplierSchema,
  transferQuerySchema,
  type CancelDispensationInput,
  type CreateDispensationInput,
  type DispenseInput,
  type GoodsReceiptInput,
  type ExpiryQuery,
  type FormularyQuery,
  type MedicineTrayInput,
  type LedgerQuery,
  type MedicineInput,
  type MedicineQuery,
  type MedicineUpdateInput,
  type PharmacyQueueQuery,
  type PrepareDispensationInput,
  type StockAdjustmentInput,
  type StockQuery,
  type StockTransferInput,
  type SupplierInput,
  type TransferQuery,
} from '@lumio/validation';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import type { AppRequest, AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { buildCtx } from '../clinical/context';
import { ExpiryService } from './expiry.service';
import { InventoryService } from './inventory.service';
import { PharmacyService } from './pharmacy.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Pharmacy and stock. Route permissions are the minimum; services add either-of, four-eyes and hospital-side checks. */
@ApiTags('pharmacy & inventory')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class PharmacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly pharmacy: PharmacyService,
    private readonly expiry: ExpiryService,
  ) {}

  private ctx(a: AuthContext, s: HospitalScope, r: AppRequest) {
    return buildCtx(this.prisma, a, s, r);
  }

  // ─────────── Catalogue ───────────

  @Get('medicines')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(medicineQuerySchema)
  @ApiOperation({ summary: 'Medicine catalogue with stock summary (inventory or pharmacy staff)' })
  async medicines(@ZodQuery(medicineQuerySchema) q: MedicineQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.listMedicines(await this.ctx(a, s, r), q);
  }

  @Post('medicines')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(medicineSchema)
  async createMedicine(@ZodBody(medicineSchema) b: MedicineInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.createMedicine(await this.ctx(a, s, r), b);
  }

  @Patch('medicines/:id')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(medicineUpdateSchema)
  async updateMedicine(@Param('id', uuidPipe) id: string, @ZodBody(medicineUpdateSchema) b: MedicineUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.updateMedicine(await this.ctx(a, s, r), id, b);
  }

  @Get('suppliers')
  @HospitalAccess('inventory.read')
  async suppliers(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.listSuppliers(await this.ctx(a, s, r));
  }

  @Post('suppliers')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(supplierSchema)
  async createSupplier(@ZodBody(supplierSchema) b: SupplierInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.createSupplier(await this.ctx(a, s, r), b);
  }

  @Get('warehouses')
  @HospitalAccess('hospital.read')
  @ApiOperation({ summary: "This hospital's warehouses and, for transfers, the organization's other warehouses" })
  async warehouses(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.warehouses(await this.ctx(a, s, r));
  }

  // ─────────── Stock ───────────

  @Get('inventory/stock')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(stockQuerySchema)
  @ApiOperation({ summary: 'Stock by medicine and batch; filters: low, expiring, expired' })
  async stock(@ZodQuery(stockQuerySchema) q: StockQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.stock(await this.ctx(a, s, r), q);
  }

  @Get('inventory/alerts')
  @HospitalAccess('hospital.read')
  async alerts(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.alerts(await this.ctx(a, s, r));
  }

  @Put('inventory/trays')
  @HospitalAccess('inventory.read')
  @ApiZodBody(medicineTraySchema)
  @ApiOperation({ summary: 'Set or clear where a medicine is kept in one store (stores or dispensing staff)' })
  async setTray(@ZodBody(medicineTraySchema) b: MedicineTrayInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.setTray(await this.ctx(a, s, r), b);
  }

  @Get('inventory/expiry')
  @HospitalAccess('inventory.read')
  @ApiZodQuery(expiryQuerySchema)
  @ApiOperation({ summary: 'Batches on hand that are expired or expire within `days`, soonest first, with their cost' })
  async expiryList(@ZodQuery(expiryQuerySchema) q: ExpiryQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.expiry.list(await this.ctx(a, s, r), q);
  }

  @Get('inventory/ledger')
  @HospitalAccess('inventory.read')
  @ApiZodQuery(ledgerQuerySchema)
  async ledger(@ZodQuery(ledgerQuerySchema) q: LedgerQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.ledger(await this.ctx(a, s, r), q);
  }

  @Get('inventory/reconciliation')
  @HospitalAccess('inventory.manage')
  @ApiOperation({ summary: 'Compare every stock balance with its ledger' })
  async reconciliation(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.reconciliation(await this.ctx(a, s, r));
  }

  @Get('inventory/receipts')
  @HospitalAccess('inventory.read')
  async receipts(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.listReceipts(await this.ctx(a, s, r));
  }

  @Post('inventory/receipts')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(goodsReceiptSchema)
  @ApiOperation({ summary: 'Receive goods from a supplier (creates batches and RECEIPT ledger rows)' })
  async receive(@ZodBody(goodsReceiptSchema) b: GoodsReceiptInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.receiveGoods(await this.ctx(a, s, r), b);
  }

  @Get('inventory/receipts/:id')
  @HospitalAccess('inventory.read')
  async receipt(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.getReceipt(this.prisma, await this.ctx(a, s, r), id);
  }

  @Post('inventory/adjustments')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(stockAdjustmentSchema)
  async adjust(@ZodBody(stockAdjustmentSchema) b: StockAdjustmentInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.adjust(await this.ctx(a, s, r), b);
  }

  // ─────────── Transfers ───────────

  @Get('stock-transfers')
  @HospitalAccess('inventory.read')
  @ApiZodQuery(transferQuerySchema)
  async transfers(@ZodQuery(transferQuerySchema) q: TransferQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.listTransfers(await this.ctx(a, s, r), q);
  }

  @Post('stock-transfers')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(stockTransferSchema)
  async createTransfer(@ZodBody(stockTransferSchema) b: StockTransferInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.createTransfer(await this.ctx(a, s, r), b);
  }

  @Get('stock-transfers/:id')
  @HospitalAccess('inventory.read')
  async transfer(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.getTransfer(await this.ctx(a, s, r), id);
  }

  @Post('stock-transfers/:id/approve')
  @HospitalAccess('inventory.transfer.approve')
  async approve(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.approveTransfer(await this.ctx(a, s, r), id);
  }

  @Post('stock-transfers/:id/dispatch')
  @HospitalAccess('inventory.manage')
  async dispatch(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.dispatchTransfer(await this.ctx(a, s, r), id);
  }

  @Post('stock-transfers/:id/receive')
  @HospitalAccess('inventory.manage')
  @ApiOperation({ summary: 'Receive a dispatched transfer (destination hospital)' })
  async receiveTransfer(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.receiveTransfer(await this.ctx(a, s, r), id);
  }

  @Post('stock-transfers/:id/cancel')
  @HospitalAccess('inventory.manage')
  @ApiZodBody(cancelDispensationSchema)
  async cancelTransfer(@Param('id', uuidPipe) id: string, @ZodBody(cancelDispensationSchema) b: CancelDispensationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.inventory.cancelTransfer(await this.ctx(a, s, r), id, b.reason);
  }

  // ─────────── Pharmacy counter ───────────

  @Get('pharmacy/queue')
  @HospitalAccess('pharmacy.prescription.read')
  @ApiZodQuery(pharmacyQueueQuerySchema)
  @ApiOperation({ summary: 'Incoming finalized prescriptions and tokens by status' })
  async queue(@ZodQuery(pharmacyQueueQuerySchema) q: PharmacyQueueQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.queue(await this.ctx(a, s, r), q);
  }

  @Get('pharmacy/formulary')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(formularyQuerySchema)
  @ApiOperation({ summary: 'Medicines with free pharmacy stock, for prescribing (doctors and pharmacy staff)' })
  async formulary(@ZodQuery(formularyQuerySchema) q: FormularyQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.formulary(await this.ctx(a, s, r), q);
  }

  @Post('pharmacy/dispensations')
  @HospitalAccess('pharmacy.token.manage')
  @ApiZodBody(createDispensationSchema)
  @ApiOperation({ summary: "Issue today's pharmacy token for a finalized prescription" })
  async createDispensation(@ZodBody(createDispensationSchema) b: CreateDispensationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.create(await this.ctx(a, s, r), b);
  }

  @Get('pharmacy/dispensations/:id')
  @HospitalAccess('pharmacy.prescription.read')
  async dispensation(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.get(await this.ctx(a, s, r), id);
  }

  @Get('pharmacy/dispensations/:id/suggestions')
  @HospitalAccess('pharmacy.prescription.read')
  @ApiOperation({ summary: 'Catalogue medicines matching each prescribed line, with free stock' })
  async suggestions(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.suggestions(await this.ctx(a, s, r), id);
  }

  @Get('pharmacy/dispensations/:id/assist')
  @HospitalAccess('pharmacy.prescription.read')
  @ApiOperation({ summary: 'Checks for the pharmacist: allergies, course quantity, medicines already collected' })
  async assist(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.assist(await this.ctx(a, s, r), id);
  }

  @Post('pharmacy/dispensations/:id/prepare')
  @HospitalAccess('pharmacy.dispense')
  @ApiZodBody(prepareDispensationSchema)
  @ApiOperation({ summary: 'Choose medicines and reserve stock first-expiry-first-out' })
  async prepare(@Param('id', uuidPipe) id: string, @ZodBody(prepareDispensationSchema) b: PrepareDispensationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.prepare(await this.ctx(a, s, r), id, b);
  }

  @Post('pharmacy/dispensations/:id/dispense')
  @HospitalAccess('pharmacy.dispense')
  @ApiZodBody(dispenseSchema)
  async dispense(@Param('id', uuidPipe) id: string, @ZodBody(dispenseSchema) b: DispenseInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.dispense(await this.ctx(a, s, r), id, b);
  }

  @Post('pharmacy/dispensations/:id/cancel')
  @HospitalAccess('pharmacy.token.manage')
  @ApiZodBody(cancelDispensationSchema)
  async cancel(@Param('id', uuidPipe) id: string, @ZodBody(cancelDispensationSchema) b: CancelDispensationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.pharmacy.cancel(await this.ctx(a, s, r), id, b.reason);
  }
}
