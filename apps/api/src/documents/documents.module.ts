import { Module, type OnModuleInit } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { ClinicalModule } from '../clinical/clinical.module';
import { DiagnosticsModule } from '../diagnostics/diagnostics.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationService } from '../notifications/notification.service';
import { OutboxWorker } from '../notifications/outbox.worker';
import { DocumentsController, PortalDocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({
  imports: [ClinicalModule, DiagnosticsModule, BillingModule, NotificationsModule],
  controllers: [DocumentsController, PortalDocumentsController],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule implements OnModuleInit {
  constructor(
    private readonly worker: OutboxWorker,
    private readonly docs: DocumentsService,
    private readonly notifications: NotificationService,
  ) {}

  /** Saved copies are made by the outbox relay, after the change is committed, with retries. */
  onModuleInit() {
    this.worker.onEvent((ev) => this.docs.fromEvent(ev));
    this.notifications.setEmailContentSource((ev, patientId) => this.docs.emailContent(ev, patientId));
  }
}
