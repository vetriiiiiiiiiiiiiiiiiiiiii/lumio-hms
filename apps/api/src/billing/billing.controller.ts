import { Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  addInvoiceItemSchema,
  billableServiceQuerySchema,
  billableServiceSchema,
  billableServiceUpdateSchema,
  cancelInvoiceSchema,
  closeSessionSchema,
  createInvoiceSchema,
  dailyReportQuerySchema,
  invoiceDiscountSchema,
  invoiceQuerySchema,
  openSessionSchema,
  paymentSchema,
  refundSchema,
  type AddInvoiceItemInput,
  type BillableServiceInput,
  type BillableServiceQuery,
  type BillableServiceUpdateInput,
  type CancelInvoiceInput,
  type CloseSessionInput,
  type CreateInvoiceInput,
  type DailyReportQuery,
  type InvoiceDiscountInput,
  type InvoiceQuery,
  type OpenSessionInput,
  type PaymentInput,
  type RefundInput,
} from '@lumio/validation';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import type { AppRequest, AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { buildCtx } from '../clinical/context';
import { BillingService } from './billing.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Unified billing: catalogue, invoices, payments, refunds, cashier sessions and daily reconciliation. */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/billing')
export class BillingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private ctx(a: AuthContext, s: HospitalScope, r: AppRequest) {
    return buildCtx(this.prisma, a, s, r);
  }

  @Get('services')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(billableServiceQuerySchema)
  async services(@ZodQuery(billableServiceQuerySchema) q: BillableServiceQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.listServices(await this.ctx(a, s, r), q);
  }

  @Post('services')
  @HospitalAccess('hospital.settings.manage')
  @ApiZodBody(billableServiceSchema)
  async createService(@ZodBody(billableServiceSchema) b: BillableServiceInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.createService(await this.ctx(a, s, r), b);
  }

  @Patch('services/:id')
  @HospitalAccess('hospital.settings.manage')
  @ApiZodBody(billableServiceUpdateSchema)
  async updateService(@Param('id', uuidPipe) id: string, @ZodBody(billableServiceUpdateSchema) b: BillableServiceUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.updateService(await this.ctx(a, s, r), id, b);
  }

  @Get('patients/:patientId/visits')
  @HospitalAccess('hospital.read')
  @ApiOperation({ summary: "A patient's recent visits here, with unbilled amounts" })
  async patientVisits(@Param('patientId', uuidPipe) patientId: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.patientVisits(await this.ctx(a, s, r), patientId);
  }

  @Get('visits/:visitId/charges')
  @HospitalAccess('hospital.read')
  @ApiOperation({ summary: 'Unbilled consultation, lab, imaging and medicine charges of a visit' })
  async charges(@Param('visitId', uuidPipe) visitId: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.visitCharges(await this.ctx(a, s, r), visitId);
  }

  @Get('due')
  @HospitalAccess('billing.invoice.read')
  @ApiOperation({ summary: "Today's outpatients who still owe something, with where they are now" })
  async due(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.dueToday(await this.ctx(a, s, r));
  }

  @Get('invoices')
  @HospitalAccess('billing.invoice.read')
  @ApiZodQuery(invoiceQuerySchema)
  async invoices(@ZodQuery(invoiceQuerySchema) q: InvoiceQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.list(await this.ctx(a, s, r), q);
  }

  @Post('invoices')
  @HospitalAccess('billing.invoice.create')
  @ApiZodBody(createInvoiceSchema)
  @ApiOperation({ summary: 'Start a draft invoice (optionally with every unbilled charge of the visit)' })
  async create(@ZodBody(createInvoiceSchema) b: CreateInvoiceInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.create(await this.ctx(a, s, r), b);
  }

  @Get('invoices/:id')
  @HospitalAccess('billing.invoice.read')
  async invoice(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.get(await this.ctx(a, s, r), id);
  }

  @Post('invoices/:id/visit-charges')
  @HospitalAccess('billing.invoice.create')
  async pull(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.pullVisitCharges(await this.ctx(a, s, r), id);
  }

  @Post('invoices/:id/items')
  @HospitalAccess('billing.invoice.create')
  @ApiZodBody(addInvoiceItemSchema)
  async addItem(@Param('id', uuidPipe) id: string, @ZodBody(addInvoiceItemSchema) b: AddInvoiceItemInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.addService(await this.ctx(a, s, r), id, b);
  }

  @Delete('invoices/:id/items/:itemId')
  @HospitalAccess('billing.invoice.create')
  async removeItem(@Param('id', uuidPipe) id: string, @Param('itemId', uuidPipe) itemId: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.removeItem(await this.ctx(a, s, r), id, itemId);
  }

  @Put('invoices/:id/items/:itemId/discount')
  @HospitalAccess('billing.discount.approve')
  @ApiZodBody(invoiceDiscountSchema)
  async discount(@Param('id', uuidPipe) id: string, @Param('itemId', uuidPipe) itemId: string, @ZodBody(invoiceDiscountSchema) b: InvoiceDiscountInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.discount(await this.ctx(a, s, r), id, itemId, b);
  }

  @Post('invoices/:id/finalize')
  @HospitalAccess('billing.invoice.create')
  async finalize(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.finalize(await this.ctx(a, s, r), id);
  }

  @Post('invoices/:id/cancel')
  @HospitalAccess('billing.invoice.create')
  @ApiZodBody(cancelInvoiceSchema)
  async cancel(@Param('id', uuidPipe) id: string, @ZodBody(cancelInvoiceSchema) b: CancelInvoiceInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.cancel(await this.ctx(a, s, r), id, b.reason);
  }

  @Post('invoices/:id/payments')
  @HospitalAccess('billing.payment.receive')
  @ApiZodBody(paymentSchema)
  @ApiOperation({ summary: 'Record a payment (idempotent per idempotencyKey). No gateway is connected.' })
  async pay(@Param('id', uuidPipe) id: string, @ZodBody(paymentSchema) b: PaymentInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.pay(await this.ctx(a, s, r), id, b);
  }

  @Post('invoices/:id/refunds')
  @HospitalAccess('billing.refund.process')
  @ApiZodBody(refundSchema)
  async refund(@Param('id', uuidPipe) id: string, @ZodBody(refundSchema) b: RefundInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.refund(await this.ctx(a, s, r), id, b);
  }

  @Get('session')
  @HospitalAccess('billing.payment.receive')
  @ApiOperation({ summary: 'My open cashier session' })
  async session(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.currentSession(await this.ctx(a, s, r));
  }

  @Post('session/open')
  @HospitalAccess('billing.payment.receive')
  @ApiZodBody(openSessionSchema)
  async open(@ZodBody(openSessionSchema) b: OpenSessionInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.open(await this.ctx(a, s, r), b);
  }

  @Post('session/close')
  @HospitalAccess('billing.payment.receive')
  @ApiZodBody(closeSessionSchema)
  async close(@ZodBody(closeSessionSchema) b: CloseSessionInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.close(await this.ctx(a, s, r), b);
  }

  @Get('sessions')
  @HospitalAccess('billing.reconcile')
  @ApiZodQuery(dailyReportQuerySchema)
  async sessions(@ZodQuery(dailyReportQuerySchema) q: DailyReportQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.sessions(await this.ctx(a, s, r), q);
  }

  @Get('reports/daily')
  @HospitalAccess('billing.reconcile')
  @ApiZodQuery(dailyReportQuerySchema)
  async daily(@ZodQuery(dailyReportQuerySchema) q: DailyReportQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.billing.dailyReport(await this.ctx(a, s, r), q);
  }
}
