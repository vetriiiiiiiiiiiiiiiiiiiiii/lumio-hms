import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { PortalBillingController } from './portal-billing.controller';

@Module({
  controllers: [BillingController, PortalBillingController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
