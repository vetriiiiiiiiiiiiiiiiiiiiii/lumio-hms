import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../common/auth/decorators';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { JobLeaseService } from '../common/cluster/job-lease.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { OutboxWorker } from '../notifications/outbox.worker';

/** A worker that has not finished a pass for this long is reported as stalled. */
const WORKER_STALL_MS = 5 * 60_000;

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  private readonly startedAt = new Date();
  /** Whether PostgreSQL enforces row-level security for our role (superusers and BYPASSRLS skip it). */
  private rls: 'enforced' | 'bypassed' | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: OutboxWorker,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly leases: JobLeaseService,
  ) {}

  /** Liveness: the process is up. */
  @Get()
  @Public()
  live() {
    return { status: 'ok' };
  }

  /**
   * Readiness for uptime monitors and the deploy script: database reachable and background work
   * moving. 503 when the database is down; "degraded" (still 200) when only the worker has stalled
   * or the outbox has a backlog, so a load balancer keeps serving while someone is alerted.
   * No counts of patients or any personal data.
   */
  @Get('ready')
  @Public()
  async ready(@Res({ passthrough: true }) res: Response) {
    const checks: Record<string, string> = {};
    let database = true;
    let backlog: { pending: number; failed: number; oldestPendingSeconds: number | null } | null = null;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = 'ok';
      if (!this.rls) {
        const [r] = await this.prisma.$queryRaw<Array<{ bypass: boolean }>>`SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`;
        this.rls = r?.bypass ? 'bypassed' : 'enforced';
      }
      checks.rowLevelSecurity = this.rls;
      const [row] = await this.prisma.$queryRaw<Array<{ pending: bigint; failed: bigint; oldest: Date | null }>>`
        SELECT count(*) FILTER (WHERE status IN ('PENDING','PROCESSING')) AS pending,
               count(*) FILTER (WHERE status = 'FAILED' AND "createdAt" > now() - interval '24 hours') AS failed,
               min("createdAt") FILTER (WHERE status IN ('PENDING','PROCESSING')) AS oldest
        FROM transactional_outbox`;
      backlog = {
        pending: Number(row?.pending ?? 0),
        failed: Number(row?.failed ?? 0),
        oldestPendingSeconds: row?.oldest ? Math.round((Date.now() - row.oldest.getTime()) / 1000) : null,
      };
    } catch {
      database = false;
      checks.database = 'unavailable';
    }

    if (!this.worker.enabled) checks.worker = 'disabled';
    else {
      const last = this.worker.lastTickAt ?? this.startedAt;
      checks.worker = Date.now() - last.getTime() > WORKER_STALL_MS ? 'stalled' : 'ok';
    }
    if (backlog) checks.outbox = backlog.oldestPendingSeconds !== null && backlog.oldestPendingSeconds > 600 ? 'backlog' : 'ok';
    // Shared jobs: the last run by any server (job_leases); per-server jobs: this server's last run.
    const jobs: Record<string, { lastRunAt: string; ok: boolean; server?: string }> = {};
    if (database) {
      for (const j of await this.leases.list().catch(() => [])) {
        if (j.lastRunAt && j.lastOk !== null) jobs[j.name] = { lastRunAt: j.lastRunAt.toISOString(), ok: j.lastOk, server: j.lastHolder ?? undefined };
      }
    }
    for (const [name, r] of this.worker.lastRun) if (!jobs[name]) jobs[name] = { lastRunAt: r.at.toISOString(), ok: r.ok };

    // In production the database role must not skip row-level security.
    const rlsProblem = this.config.NODE_ENV === 'production' && checks.rowLevelSecurity === 'bypassed';
    const status = !database ? 'unavailable' : rlsProblem || Object.values(checks).some((v) => v === 'stalled' || v === 'backlog') ? 'degraded' : 'ok';
    if (!database) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return {
      status,
      checks,
      ...(backlog ? { outbox: backlog } : {}),
      jobs,
      release: this.config.APP_RELEASE ?? null,
      uptimeSeconds: Math.round(process.uptime()),
    };
  }
}
