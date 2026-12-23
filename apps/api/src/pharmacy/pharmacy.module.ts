import { Module, type OnModuleInit } from '@nestjs/common';
import { OutboxWorker } from '../notifications/outbox.worker';
import { ExpiryService } from './expiry.service';
import { InventoryService } from './inventory.service';
import { PharmacyController } from './pharmacy.controller';
import { PharmacyService } from './pharmacy.service';
import { PortalPharmacyController } from './portal-pharmacy.controller';

@Module({
  controllers: [PharmacyController, PortalPharmacyController],
  providers: [ExpiryService, InventoryService, PharmacyService],
  exports: [InventoryService, PharmacyService],
})
export class PharmacyModule implements OnModuleInit {
  constructor(
    private readonly worker: OutboxWorker,
    private readonly expiry: ExpiryService,
  ) {}

  onModuleInit() {
    this.worker.register({ name: 'stock-expiry', everyMs: 60 * 60_000, run: () => this.expiry.sweep() });
  }
}
