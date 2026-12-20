import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { scrubStack, scrubText } from './scrub';
import { authHeader, buildEnvelope, parseDsn, type ErrorEvent, type SentryDsn } from './sentry';

export interface ReportInput {
  source: 'api' | 'job' | 'worker' | 'realtime' | 'voice';
  code: string;
  error: unknown;
  requestId?: string;
  route?: string;
  method?: string;
}

/**
 * One place for unexpected errors: a scrubbed row in system_errors (shown to platform admins) and,
 * when SENTRY_DSN is set, a scrubbed event to Sentry. Reporting never throws and never blocks a response.
 */
@Injectable()
export class ErrorReporter {
  private readonly logger = new Logger('Errors');
  private readonly dsn: SentryDsn | undefined;
  /** Simple flood guard: at most this many Sentry events per minute. */
  private window = { start: 0, sent: 0 };

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.dsn = parseDsn(config.SENTRY_DSN);
    if (config.SENTRY_DSN && !this.dsn) this.logger.warn('SENTRY_DSN is set but not a valid DSN; Sentry reporting is off');
  }

  get sentryEnabled(): boolean {
    return Boolean(this.dsn);
  }

  report(input: ReportInput): void {
    const err = input.error instanceof Error ? input.error : new Error(String(input.error));
    const message = scrubText(err.message || err.name);
    this.logger.error({ source: input.source, code: input.code, requestId: input.requestId, route: input.route, name: err.name, message, stack: scrubStack(err.stack) });
    this.prisma.systemError
      .create({ data: { source: input.source, code: input.code, message, requestId: input.requestId } })
      .catch(() => undefined);
    if (this.dsn) void this.toSentry({ source: input.source, code: input.code, message, errorName: err.name, stack: err.stack, requestId: input.requestId, route: input.route, method: input.method });
  }

  private async toSentry(e: ErrorEvent): Promise<void> {
    const now = Date.now();
    if (now - this.window.start > 60_000) this.window = { start: now, sent: 0 };
    if (this.window.sent >= this.config.SENTRY_MAX_EVENTS_PER_MINUTE) return;
    this.window.sent++;
    try {
      const res = await fetch(this.dsn!.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': authHeader(this.dsn!) },
        body: buildEnvelope(this.dsn!, e, { environment: this.config.SENTRY_ENVIRONMENT ?? this.config.NODE_ENV, release: this.config.APP_RELEASE }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) this.logger.warn({ msg: 'Sentry rejected an event', status: res.status });
    } catch (x) {
      this.logger.warn({ msg: 'Sentry unreachable', error: (x as Error).message });
    }
  }
}

@Global()
@Module({ providers: [ErrorReporter], exports: [ErrorReporter] })
export class MonitoringModule {}
