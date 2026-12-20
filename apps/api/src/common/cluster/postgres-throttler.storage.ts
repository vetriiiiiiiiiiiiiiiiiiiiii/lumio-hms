import { Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/**
 * Rate-limit counters. The sign-in limit ('auth') is kept in PostgreSQL when RATE_LIMIT_STORE=postgres,
 * so it holds across all API servers (password guessing cannot be spread over servers). The general
 * per-minute limit stays in memory per server: it protects each server, and a database write per
 * request would cost more than it saves.
 */
@Injectable()
export class LumioThrottlerStorage implements ThrottlerStorage {
  private readonly memory = new ThrottlerStorageService();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    if (throttlerName !== 'auth' || this.config.RATE_LIMIT_STORE !== 'postgres') {
      return this.memory.increment(key, ttl, limit, blockDuration, throttlerName);
    }
    const k = `${throttlerName}:${key}`;
    const [row] = await this.prisma.$queryRaw<Array<{ hits: number; expiresAt: Date; blockedUntil: Date | null }>>`
      INSERT INTO rate_limit_hits (key, hits, "expiresAt") VALUES (${k}, 1, now() + make_interval(secs => ${ttl / 1000}))
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN rate_limit_hits."expiresAt" <= now() THEN 1 ELSE rate_limit_hits.hits + 1 END,
        "expiresAt" = CASE WHEN rate_limit_hits."expiresAt" <= now() THEN EXCLUDED."expiresAt" ELSE rate_limit_hits."expiresAt" END,
        "blockedUntil" = CASE
          WHEN rate_limit_hits."blockedUntil" > now() THEN rate_limit_hits."blockedUntil"
          WHEN rate_limit_hits."expiresAt" > now() AND rate_limit_hits.hits + 1 > ${limit} THEN now() + make_interval(secs => ${blockDuration / 1000})
          ELSE NULL END
      RETURNING hits, "expiresAt", "blockedUntil"`;
    const now = Date.now();
    const blocked = !!row?.blockedUntil && row.blockedUntil.getTime() > now;
    return {
      totalHits: row?.hits ?? 1,
      timeToExpire: Math.max(0, Math.ceil(((row?.expiresAt.getTime() ?? now) - now) / 1000)),
      isBlocked: blocked,
      timeToBlockExpire: blocked ? Math.ceil((row!.blockedUntil!.getTime() - now) / 1000) : 0,
    };
  }

  /** Removes expired counters (periodic job). */
  async cleanup(): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM rate_limit_hits WHERE "expiresAt" < now() AND ("blockedUntil" IS NULL OR "blockedUntil" < now())`;
  }
}
