import { Module, type OnModuleInit } from '@nestjs/common';
import { InteropModule } from '../interop/interop.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OutboxWorker } from '../notifications/outbox.worker';
import { AbdmGatewayController, AbdmPlatformController, AbdmStaffController } from './abdm.controller';
import { AbdmService } from './abdm.service';

@Module({
  imports: [InteropModule, NotificationsModule],
  controllers: [AbdmGatewayController, AbdmStaffController, AbdmPlatformController],
  providers: [AbdmService],
})
export class AbdmModule implements OnModuleInit {
  constructor(private readonly worker: OutboxWorker, private readonly abdm: AbdmService) {}

  onModuleInit() {
    // Retries gateway calls that failed, expires link codes, and clears processed inbox bodies.
    this.worker.register({ name: 'abdm-inbox', everyMs: 30_000, run: () => this.abdm.processDue() });
  }
}
