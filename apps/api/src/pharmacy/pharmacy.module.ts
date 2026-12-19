import { Module } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { PharmacyController } from './pharmacy.controller';
import { PharmacyService } from './pharmacy.service';
import { PortalPharmacyController } from './portal-pharmacy.controller';

@Module({
  controllers: [PharmacyController, PortalPharmacyController],
  providers: [InventoryService, PharmacyService],
  exports: [InventoryService, PharmacyService],
})
export class PharmacyModule {}
