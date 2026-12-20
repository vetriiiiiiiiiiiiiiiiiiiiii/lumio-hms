import { Module, type OnModuleInit } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OutboxWorker } from '../notifications/outbox.worker';
import { HospitalReportsController, HospitalSettingsController, HospitalSupportAccessController, PlatformAdminController } from './admin.controller';
import { HospitalSettingsService } from './hospital-settings.service';
import { PlatformService } from './platform.service';
import { ReportsService } from './reports.service';
import { SupportAccessService } from './support-access.service';

@Module({
  imports: [AuthModule],
  controllers: [HospitalReportsController, HospitalSettingsController, HospitalSupportAccessController, PlatformAdminController],
  providers: [ReportsService, HospitalSettingsService, SupportAccessService, PlatformService],
  exports: [SupportAccessService],
})
export class AdminModule implements OnModuleInit {
  constructor(
    private readonly worker: OutboxWorker,
    private readonly support: SupportAccessService,
  ) {}

  onModuleInit() {
    this.worker.register({ name: 'support-access-expiry', everyMs: 60_000, run: () => this.support.sweepExpired() });
  }
}
