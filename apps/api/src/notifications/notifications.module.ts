import { Global, Module } from '@nestjs/common';
import { EmailProvider, ResendEmailProvider } from './email.provider';

/**
 * Phase 1: direct transactional email for account flows.
 * Phase 7 adds the outbox-driven notification engine (retries, preferences, SMS/WhatsApp/voice).
 */
@Global()
@Module({
  providers: [{ provide: EmailProvider, useClass: ResendEmailProvider }],
  exports: [EmailProvider],
})
export class NotificationsModule {}
