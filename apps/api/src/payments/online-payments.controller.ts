import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { onlinePaymentConfirmSchema, onlinePaymentListQuerySchema } from '@lumio/validation';
import type { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, Public, ReqCtx, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { OnlinePaymentsService } from './online-payments.service';

/** A patient pays one of their own bills online (Razorpay checkout in the browser). */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalOnlinePaymentsController {
  constructor(private readonly payments: OnlinePaymentsService, private readonly prisma: PrismaService) {}

  private async patientId(auth: AuthContext) {
    const a = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!a) throw Errors.notFound('Patient profile');
    return a.patientId;
  }

  @Get('online-payment')
  @SelfAccess('self.billing.read')
  @ApiOperation({ summary: 'Whether bills can be paid online here' })
  availability() {
    return { available: this.payments.available, provider: 'razorpay' };
  }

  @Post('invoices/:id/online-payment')
  @SelfAccess('self.billing.pay')
  @ApiOperation({ summary: 'Start paying what is owed on this bill online; returns the Razorpay checkout details' })
  async start(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    return this.payments.start(auth.userId, await this.patientId(auth), id, clientInfo(req));
  }

  @Post('online-payments/confirm')
  @SelfAccess('self.billing.pay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'After checkout: the server checks the signature and asks Razorpay before applying the payment' })
  @ApiZodBody(onlinePaymentConfirmSchema)
  async confirm(@ZodBody(onlinePaymentConfirmSchema) body: z.output<typeof onlinePaymentConfirmSchema>, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    return this.payments.confirmFromCheckout(await this.patientId(auth), body, clientInfo(req));
  }
}

/** Staff view of online payments, for reconciliation and the ones that need someone to act. */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/billing/online-payments')
export class OnlinePaymentsController {
  constructor(private readonly payments: OnlinePaymentsService) {}

  @Get()
  @HospitalAccess('billing.invoice.read')
  @ApiOperation({ summary: 'Online payments at this hospital (filter by status, e.g. NEEDS_REVIEW)' })
  @ApiZodQuery(onlinePaymentListQuerySchema)
  list(@ZodQuery(onlinePaymentListQuerySchema) q: z.output<typeof onlinePaymentListQuerySchema>, @CurrentHospital() scope: HospitalScope) {
    return this.payments.list(scope, q.status);
  }
}

/** Razorpay calls this; it carries no user. Accepted only with a valid signature over the exact body. */
@ApiTags('integrations')
@Controller('payments/razorpay')
export class RazorpayWebhookController {
  constructor(private readonly payments: OnlinePaymentsService) {}

  @Post('webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Razorpay webhook (payment.captured, order.paid, payment.failed); X-Razorpay-Signature required' })
  webhook(@Req() req: RawBodyRequest<AppRequest>, @Headers('x-razorpay-signature') signature?: string) {
    return this.payments.webhook(req.rawBody, signature);
  }
}
