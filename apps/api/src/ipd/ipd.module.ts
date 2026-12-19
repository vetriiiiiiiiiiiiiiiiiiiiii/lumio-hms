import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical/clinical.module';
import { AdmissionsService } from './admissions.service';
import { IpdController } from './ipd.controller';
import { NursingService } from './nursing.service';
import { PortalIpdController } from './portal-ipd.controller';

@Module({
  imports: [ClinicalModule],
  controllers: [IpdController, PortalIpdController],
  providers: [AdmissionsService, NursingService],
})
export class IpdModule {}
