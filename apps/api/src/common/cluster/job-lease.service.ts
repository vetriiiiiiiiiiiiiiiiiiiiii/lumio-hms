import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { newInstanceId } from './instance';

export interface JobRecord {
  name: string;
  lastRunAt: Date | null;
  lastOk: boolean | null;
  lastHolder: string | null;
}

/**
 * Leases make a periodic job run on one API server per period, however many servers run.
 * A server takes the lease only when it has expired (or it already holds it); a server that
 * stops simply lets its lease run out and another takes over.
 */
@Injectable()
export class JobLeaseService {
  /** This server's id. */
  readonly holder = newInstanceId();

  constructor(private readonly prisma: PrismaService) {}

  /** True when this server now holds the lease for `ms` milliseconds. */
  async acquire(name: string, ms: number, holder: string = this.holder): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ name: string }>>`
      INSERT INTO job_leases (name, holder, "leasedUntil") VALUES (${name}, ${holder}, now() + make_interval(secs => ${ms / 1000}))
      ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, "leasedUntil" = EXCLUDED."leasedUntil"
      WHERE job_leases."leasedUntil" <= now() OR job_leases.holder = EXCLUDED.holder
      RETURNING name`;
    return rows.length === 1;
  }

  /** Records how the run went (shown on /health/ready and the platform jobs page). */
  async finish(name: string, ok: boolean, error: string | null, holder: string = this.holder): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO job_leases (name, "lastRunAt", "lastOk", "lastError", "lastHolder") VALUES (${name}, now(), ${ok}, ${error}, ${holder})
      ON CONFLICT (name) DO UPDATE SET "lastRunAt" = now(), "lastOk" = ${ok}, "lastError" = ${error}, "lastHolder" = ${holder}`;
  }

  async list(): Promise<JobRecord[]> {
    return this.prisma.jobLease.findMany({ orderBy: { name: 'asc' }, select: { name: true, lastRunAt: true, lastOk: true, lastHolder: true } });
  }
}
