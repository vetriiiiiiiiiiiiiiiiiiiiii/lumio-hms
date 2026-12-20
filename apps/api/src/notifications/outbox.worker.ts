import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@lumio/db';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { ErrorReporter } from '../common/monitoring/error-reporter.service';
import { JobLeaseService } from '../common/cluster/job-lease.service';
import { LumioThrottlerStorage } from '../common/cluster/postgres-throttler.storage';
import { PrismaService } from '../common/prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { NotificationService } from './notification.service';

export const OUTBOX_MAX_ATTEMPTS = 8;

export interface ClaimedEvent {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  hospitalId: string | null;
  payload: Prisma.JsonValue;
  attempts: number;
  createdAt: Date;
}

/** Hooks other modules (e.g. the voice receptionist) register to run on a schedule with the workers. */
export type PeriodicJob = {
  name: string;
  everyMs: number;
  run: () => Promise<unknown>;
  /** Runs on every API server (work on this server's own connections). Default: once across all servers. */
  perInstance?: boolean;
};

/**
 * Transactional outbox relay. Domain changes write an outbox row in the same transaction; this worker
 * publishes each committed row to live screens and the notification engine, then marks it PUBLISHED.
 * Failures are retried with backoff and end as FAILED after OUTBOX_MAX_ATTEMPTS, so nothing is lost silently.
 * Runs in-process with PostgreSQL row locks (SKIP LOCKED): several API instances can run it safely.
 */
@Injectable()
export class OutboxWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Outbox');
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly jobs: PeriodicJob[] = [];
  /** Last successful relay/delivery pass and last run of each periodic job (for health checks). */
  lastTickAt: Date | undefined;
  readonly lastRun = new Map<string, { at: Date; ok: boolean }>();
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly reporter: ErrorReporter,
    private readonly leases: JobLeaseService,
    private readonly throttleStore: LumioThrottlerStorage,
  ) {
    this.register({ name: 'reminders', everyMs: 15 * 60_000, run: () => this.notifications.sweepReminders() });
    this.register({ name: 'socket-revocation', everyMs: 60_000, perInstance: true, run: () => this.realtime.sweepRevoked() });
    this.register({ name: 'rate-limit-cleanup', everyMs: 10 * 60_000, run: () => this.throttleStore.cleanup() });
  }

  register(job: PeriodicJob) {
    this.jobs.push(job);
  }

  /** Other modules (saved documents) handle committed events too. A handler that throws makes the event retry. */
  private readonly handlers: Array<(ev: ClaimedEvent) => Promise<unknown>> = [];
  onEvent(handler: (ev: ClaimedEvent) => Promise<unknown>) {
    this.handlers.push(handler);
  }

  get enabled() {
    return this.config.WORKERS_ENABLED ?? this.config.NODE_ENV !== 'test';
  }

  onApplicationBootstrap() {
    if (!this.enabled) return;
    this.timers.push(setInterval(() => void this.tick(), this.config.OUTBOX_POLL_MS));
    for (const j of this.jobs) this.timers.push(setInterval(() => void this.scheduledRun(j), j.everyMs));
  }

  /**
   * A timer fired. Shared jobs run only on the server that takes the lease (90% of the period, so
   * each period runs once and a stopped server's lease lapses before the next period).
   */
  async scheduledRun(j: PeriodicJob): Promise<'ran' | 'skipped'> {
    if (!j.perInstance) {
      try {
        if (!(await this.leases.acquire(j.name, Math.max(1000, Math.floor(j.everyMs * 0.9))))) return 'skipped';
      } catch (e) {
        this.reporter.report({ source: 'job', code: `JOB_LEASE_FAILED:${j.name}`, error: e });
        return 'skipped';
      }
    }
    await this.runJob(j);
    return 'ran';
  }

  /** Runs one periodic job now, recording when it last finished (shown on /health/ready and the platform page). */
  async runJob(j: PeriodicJob): Promise<void> {
    let ok = true;
    let error: string | null = null;
    try {
      await j.run();
    } catch (e) {
      ok = false;
      error = (e instanceof Error ? e.name : 'Error').slice(0, 100);
      this.reporter.report({ source: 'job', code: `JOB_FAILED:${j.name}`, error: e });
    }
    this.lastRun.set(j.name, { at: new Date(), ok });
    if (!j.perInstance) await this.leases.finish(j.name, ok, error).catch(() => undefined);
  }

  onModuleDestroy() {
    for (const t of this.timers) clearInterval(t);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.relay();
      await this.notifications.deliverDue();
      this.lastTickAt = new Date();
    } catch (e) {
      this.reporter.report({ source: 'worker', code: 'WORKER_TICK_FAILED', error: e });
    } finally {
      this.running = false;
    }
  }

  /** Publishes up to `limit` due events. Returns counts. Tests call this directly. */
  async relay(limit = 100): Promise<{ published: number; retrying: number; failed: number; notifications: number }> {
    await this.prisma.$executeRaw`UPDATE transactional_outbox SET status = 'PENDING' WHERE status = 'PROCESSING' AND "availableAt" < now() - interval '5 minutes'`;
    const rows = await this.prisma.$queryRaw<ClaimedEvent[]>`
      UPDATE transactional_outbox SET status = 'PROCESSING', attempts = attempts + 1, "availableAt" = now()
      WHERE id IN (SELECT id FROM transactional_outbox WHERE status = 'PENDING' AND "availableAt" <= now() ORDER BY "createdAt", id FOR UPDATE SKIP LOCKED LIMIT ${limit})
      RETURNING id, "eventType", "aggregateType", "aggregateId", "hospitalId", payload, attempts, "createdAt"`;
    rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const out = { published: 0, retrying: 0, failed: 0, notifications: 0 };
    for (const ev of rows) {
      try {
        // Handlers first: they are idempotent, so a retry after a later failure repeats nothing.
        for (const h of this.handlers) await h(ev);
        out.notifications += await this.notifications.fromEvent(ev);
        this.realtime.publish(ev);
        await this.prisma.transactionalOutbox.update({ where: { id: ev.id }, data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null } });
        out.published++;
      } catch (e) {
        const error = (e as Error).message.slice(0, 500);
        const give = ev.attempts >= OUTBOX_MAX_ATTEMPTS;
        await this.prisma.transactionalOutbox.update({
          where: { id: ev.id },
          data: give ? { status: 'FAILED', lastError: error } : { status: 'PENDING', lastError: error, availableAt: new Date(Date.now() + Math.min(3600, 10 * 2 ** ev.attempts) * 1000) },
        });
        if (give) this.reporter.report({ source: 'worker', code: 'OUTBOX_EVENT_FAILED', error: new Error(`${ev.eventType} ${ev.id}: ${error}`) });
        this.logger.error({ msg: give ? 'outbox event failed permanently' : 'outbox event failed; will retry', eventId: ev.id, eventType: ev.eventType, attempts: ev.attempts, error });
        if (give) out.failed++;
        else out.retrying++;
      }
    }
    return out;
  }

  /** Runs relay and delivery until nothing is due (tests and the admin "process now" action). */
  async drain(maxRounds = 50) {
    const total = { published: 0, notifications: 0, sent: 0, skipped: 0, failed: 0 };
    for (let i = 0; i < maxRounds; i++) {
      const r = await this.relay(500);
      const d = await this.notifications.deliverDue(500);
      total.published += r.published;
      total.notifications += r.notifications;
      total.sent += d.sent;
      total.skipped += d.skipped;
      total.failed += d.failed + r.failed;
      if (r.published + r.retrying + r.failed === 0 && d.sent + d.skipped + d.failed + d.retrying === 0) break;
    }
    return total;
  }
}
