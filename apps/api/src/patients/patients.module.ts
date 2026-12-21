import { PortalProfilesService } from './portal-profiles.service';
import { Module } from '@nestjs/common';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { PatientsController } from './patients.controller';
import { PortalAppointmentsController } from './portal-appointments.controller';
import { StaffPatientsController } from './staff-patients.controller';
import { StaffPatientsService } from './staff-patients.service';

@Module({
  imports: [SchedulingModule],
  controllers: [PatientsController, StaffPatientsController, PortalAppointmentsController],
  providers: [StaffPatientsService, PortalProfilesService],
  exports: [StaffPatientsService],
})
export class PatientsModule {}
