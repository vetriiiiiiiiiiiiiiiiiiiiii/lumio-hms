import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical/clinical.module';
import { CatalogueService } from './catalogue.service';
import { DiagnosticsController } from './diagnostics.controller';
import { InvestigationsService } from './investigations.service';
import { LabService } from './lab.service';
import { PortalDiagnosticsController } from './portal-diagnostics.controller';
import { RadiologyService } from './radiology.service';
import { StorageService } from './storage.service';

@Module({
  imports: [ClinicalModule],
  controllers: [DiagnosticsController, PortalDiagnosticsController],
  providers: [CatalogueService, LabService, RadiologyService, InvestigationsService, StorageService],
  exports: [StorageService, InvestigationsService],
})
export class DiagnosticsModule {}
