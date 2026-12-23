import { Inject, Injectable } from '@nestjs/common';
import { maskEmail } from '@lumio/shared-utils';
import { AuditService } from '../audit/audit.service';
import { MfaService } from '../auth/mfa.service';
import { SessionService } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { EmailProvider } from '../notifications/email.provider';

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/**
 * Lumio platform view: counts and health only. Nothing here returns a patient, a clinical record
 * or a bill — platform administrators reach hospital data only through approved support access.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly email: EmailProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  emailStatus() {
    return { configured: this.email.configured, from: this.config.EMAIL_FROM };
  }

  /** Sends one fixed message right away (no queue) and reports exactly what the provider said. */
  async sendTestEmail(actor: AuthContext, to: string, client: ClientInfo) {
    const text = 'This is a test email from Lumio HMS. If you can read it, email is working.';
    const r = await this.email.send({ to, subject: 'Lumio HMS test email', text, html: `<p>${text}</p>`, template: 'platform_test' });
    await this.audit.record({ actorType: 'USER', actorUserId: actor.userId, action: 'platform.email_tested', entityType: 'Email', accessVia: 'platform', metadata: { to: maskEmail(to), result: r.status, ...(r.status === 'FAILED' ? { error: r.error } : {}) }, ...client });
    return r;
  }

  /** Platform-level two-factor reset (platform accounts, and staff a hospital admin cannot reset). Never patients. */
  async resetMfa(actor: AuthContext, userId: string, reason: string, client: ClientInfo) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { userType: true } });
    if (!user || user.userType === 'PATIENT') throw Errors.notFound('Staff or platform user');
    await this.mfa.adminReset(userId, { actorUserId: actor.userId, reason, accessVia: 'platform', client });
  }

  async overview(now = new Date()) {
    const since30 = new Date(now.getTime() - 30 * 86_400_000);
    const since24h = new Date(now.getTime() - 86_400_000);
    const [orgs, hospitals, users, usage, errors24h, errorsBySource, outbox, deliveries, dbStart] = await Promise.all([
      this.prisma.organization.count(),
      this.prisma.hospital.findMany({ orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, status: true, city: true, organization: { select: { name: true } } } }),
      this.prisma.user.groupBy({ by: ['userType', 'status'], _count: { _all: true } }),
      this.prisma.$queryRaw<{ hospitalId: string; staff: bigint; patients: bigint; appointments: bigint; visits: bigint; calls: bigint; minutes: bigint | null; cost: bigint | null; sent: bigint; failed: bigint; activeSupport: bigint }[]>`
        SELECT h."id" AS "hospitalId",
          (SELECT COUNT(*) FROM "staff" s WHERE s."hospitalId" = h."id" AND s."status" = 'ACTIVE') AS staff,
          (SELECT COUNT(*) FROM "patients" p WHERE p."registeredAtHospitalId" = h."id" AND p."status" <> 'MERGED') AS patients,
          (SELECT COUNT(*) FROM "appointments" a WHERE a."hospitalId" = h."id" AND a."createdAt" >= ${since30}) AS appointments,
          (SELECT COUNT(*) FROM "visits" v WHERE v."hospitalId" = h."id" AND v."checkedInAt" >= ${since30}) AS visits,
          (SELECT COUNT(*) FROM "voice_calls" c WHERE c."hospitalId" = h."id" AND c."startedAt" >= ${since30}) AS calls,
          (SELECT SUM(c."durationSeconds") / 60 FROM "voice_calls" c WHERE c."hospitalId" = h."id" AND c."startedAt" >= ${since30}) AS minutes,
          (SELECT SUM(c."costPaise") FROM "voice_calls" c WHERE c."hospitalId" = h."id" AND c."startedAt" >= ${since30}) AS cost,
          (SELECT COUNT(*) FROM "notification_deliveries" d JOIN "notifications" nn ON nn."id" = d."notificationId" WHERE nn."hospitalId" = h."id" AND d."createdAt" >= ${since30} AND d."status" = 'SENT' AND d."channel" <> 'PORTAL') AS sent,
          (SELECT COUNT(*) FROM "notification_deliveries" d JOIN "notifications" nn ON nn."id" = d."notificationId" WHERE nn."hospitalId" = h."id" AND d."createdAt" >= ${since30} AND d."status" = 'FAILED') AS failed,
          (SELECT COUNT(*) FROM "support_access_grants" g WHERE g."hospitalId" = h."id" AND g."status" = 'APPROVED' AND g."expiresAt" > ${now}) AS "activeSupport"
        FROM "hospitals" h`,
      this.prisma.systemError.count({ where: { occurredAt: { gte: since24h } } }),
      this.prisma.systemError.groupBy({ by: ['source'], where: { occurredAt: { gte: since24h } }, _count: { _all: true } }),
      this.prisma.transactionalOutbox.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.notificationDelivery.groupBy({ by: ['status'], where: { createdAt: { gte: since30 } }, _count: { _all: true } }),
      Promise.resolve(Date.now()),
    ]);
    await this.prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Date.now() - dbStart;
    const u = new Map(usage.map((x) => [x.hospitalId, x]));
    const count = (t: string, s?: string) => users.filter((x) => x.userType === t && (!s || x.status === s)).reduce((a, x) => a + x._count._all, 0);
    return {
      generatedAt: now,
      organizations: orgs,
      hospitals: hospitals.map((h) => {
        const x = u.get(h.id);
        return {
          id: h.id, code: h.code, name: h.name, status: h.status, city: h.city, organization: h.organization.name,
          activeStaff: n(x?.staff), patientsRegistered: n(x?.patients),
          last30Days: { appointmentsBooked: n(x?.appointments), visits: n(x?.visits), aiCalls: n(x?.calls), aiMinutes: n(x?.minutes), aiCostRupees: n(x?.cost) / 100, messagesSent: n(x?.sent), messagesFailed: n(x?.failed) },
          activeSupportGrants: n(x?.activeSupport),
        };
      }),
      users: {
        staff: { total: count('STAFF'), active: count('STAFF', 'ACTIVE') },
        patients: { total: count('PATIENT'), active: count('PATIENT', 'ACTIVE') },
        platform: { total: count('PLATFORM'), active: count('PLATFORM', 'ACTIVE') },
      },
      health: {
        uptimeSeconds: Math.round(process.uptime()),
        databaseLatencyMs: dbLatencyMs,
        errorsLast24h: errors24h,
        errorsBySource: Object.fromEntries(errorsBySource.map((e) => [e.source, e._count._all])),
        outbox: Object.fromEntries(outbox.map((o) => [o.status, o._count._all])),
        deliveriesLast30Days: Object.fromEntries(deliveries.map((d) => [d.status, d._count._all])),
      },
    };
  }

  async errors(q: { limit: number; source?: string }) {
    const rows = await this.prisma.systemError.findMany({ where: q.source ? { source: q.source } : {}, orderBy: { occurredAt: 'desc' }, take: q.limit, select: { id: true, occurredAt: true, source: true, code: true, message: true, requestId: true } });
    return rows;
  }

  async users() {
    const rows = await this.prisma.user.findMany({
      where: { userType: 'PLATFORM' },
      orderBy: { fullName: 'asc' },
      select: {
        id: true, fullName: true, email: true, status: true, lastLoginAt: true, createdAt: true, mfa: { select: { enabledAt: true } },
        roles: { where: { revokedAt: null, hospitalId: null, organizationId: null }, select: { role: { select: { code: true, name: true } } } },
      },
    });
    return rows.map((r) => ({ id: r.id, name: r.fullName, email: r.email, status: r.status, mfaEnabled: Boolean(r.mfa?.enabledAt), lastLoginAt: r.lastLoginAt, createdAt: r.createdAt, roles: r.roles.map((x) => x.role) }));
  }

  /** Disable or re-enable a platform account. Disabling ends every session at once. */
  async setUserStatus(actor: AuthContext, userId: string, input: { status: 'ACTIVE' | 'DISABLED'; reason: string }, client: ClientInfo) {
    if (userId === actor.userId) throw Errors.forbidden('You cannot change your own account status', 'SELF_STATUS_CHANGE');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, userType: true, status: true } });
    if (!user || user.userType !== 'PLATFORM') throw Errors.notFound('Platform user');
    if (user.status === input.status) throw Errors.conflict(`The account is already ${input.status.toLowerCase()}`, 'NO_CHANGE');
    if (user.status === 'PENDING') throw Errors.conflict('The account has not been activated yet', 'ACCOUNT_PENDING');
    if (input.status === 'DISABLED') {
      const activeAdmins = await this.prisma.user.count({
        where: { userType: 'PLATFORM', status: 'ACTIVE', id: { not: userId }, roles: { some: { revokedAt: null, role: { code: 'LUMIO_SUPER_ADMIN' } } } },
      });
      if (!activeAdmins) throw Errors.conflict('At least one other active Lumio super admin must remain', 'LAST_SUPER_ADMIN');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: input.status } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: input.status === 'DISABLED' ? 'platform_user.disabled' : 'platform_user.enabled', entityType: 'User', entityId: userId, accessVia: 'platform', metadata: { reason: input.reason }, ...client },
        tx,
      );
    });
    if (input.status === 'DISABLED') await this.sessions.revokeAllForUser(userId, 'account_disabled');
    return (await this.users()).find((x) => x.id === userId);
  }
}
