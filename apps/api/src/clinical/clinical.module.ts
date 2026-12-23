import { Module } from '@nestjs/common';
import { PharmacyModule } from '../pharmacy/pharmacy.module';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { CareAccessService } from './care-access.service';
import { CarePlanService } from './care-plan.service';
import { ClinicalController } from './clinical.controller';
import { ConsultationsService } from './consultations.service';
import { PortalClinicalController } from './portal-clinical.controller';
import { PrescriptionsService } from './prescriptions.service';
import { RecordsService } from './records.service';
import { TimelineService } from './timeline.service';

@Module({
  imports: [SchedulingModule, PharmacyModule],
  controllers: [ClinicalController, PortalClinicalController],
  providers: [CareAccessService, ConsultationsService, RecordsService, PrescriptionsService, CarePlanService, TimelineService],
  exports: [CareAccessService],
})
export class ClinicalModule {}
