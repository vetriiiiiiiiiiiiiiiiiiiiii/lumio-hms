import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { NotConnectedSmsProvider, NotConnectedVoiceProvider, NotConnectedWhatsAppProvider, OutboundVoiceProvider, SmsProvider, WhatsAppProvider } from './channels';
import { EmailProvider, ResendEmailProvider } from './email.provider';
import { NotificationService } from './notification.service';
import { HospitalNotificationsController, PlatformJobsController, PortalNotificationsController } from './notifications.controller';
import { OutboxWorker } from './outbox.worker';

/**
 * Communication: transactional email (account flows), the outbox relay, patient notifications on
 * portal / email / SMS / WhatsApp / outbound voice, and live updates over Socket.IO.
 * SMS, WhatsApp and voice adapters are "not connected" until provider credentials exist.
 */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [PortalNotificationsController, HospitalNotificationsController, PlatformJobsController],
  providers: [
    { provide: EmailProvider, useClass: ResendEmailProvider },
    { provide: SmsProvider, useClass: NotConnectedSmsProvider },
    { provide: WhatsAppProvider, useClass: NotConnectedWhatsAppProvider },
    { provide: OutboundVoiceProvider, useClass: NotConnectedVoiceProvider },
    RealtimeGateway,
    NotificationService,
    OutboxWorker,
  ],
  exports: [EmailProvider, NotificationService, OutboxWorker, RealtimeGateway],
})
export class NotificationsModule {}
