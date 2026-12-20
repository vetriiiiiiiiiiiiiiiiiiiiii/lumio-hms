import { Module } from '@nestjs/common';
import { OnlinePaymentsController, PortalOnlinePaymentsController, RazorpayWebhookController } from '../payments/online-payments.controller';
import { OnlinePaymentsService } from '../payments/online-payments.service';
import { RazorpayClient } from '../payments/razorpay.client';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { PortalBillingController } from './portal-billing.controller';

@Module({
  controllers: [BillingController, PortalBillingController, PortalOnlinePaymentsController, OnlinePaymentsController, RazorpayWebhookController],
  providers: [BillingService, RazorpayClient, OnlinePaymentsService],
  exports: [BillingService],
})
export class BillingModule {}
