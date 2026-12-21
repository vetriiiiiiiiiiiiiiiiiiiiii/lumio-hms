import { PrismaService } from '../common/prisma/prisma.service';
import { ExotelVoiceProvider } from './exotel-voice.provider';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { MetaWhatsAppProvider, Msg91SmsProvider } from './providers';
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
    { provide: SmsProvider, inject: [APP_CONFIG], useFactory: (c: AppConfig) => (c.SMS_PROVIDER === 'msg91' ? new Msg91SmsProvider(c) : new NotConnectedSmsProvider()) },
    { provide: WhatsAppProvider, inject: [APP_CONFIG], useFactory: (c: AppConfig) => (c.WHATSAPP_PROVIDER === 'meta' ? new MetaWhatsAppProvider(c) : new NotConnectedWhatsAppProvider()) },
    { provide: OutboundVoiceProvider, inject: [APP_CONFIG, PrismaService], useFactory: (c: AppConfig, prisma: PrismaService) => (c.TELEPHONY_PROVIDER === 'exotel' ? new ExotelVoiceProvider(c, prisma) : new NotConnectedVoiceProvider()) },
    RealtimeGateway,
    NotificationService,
    OutboxWorker,
  ],
  exports: [EmailProvider, NotificationService, OutboxWorker, RealtimeGateway, SmsProvider],
})
export class NotificationsModule {}
