import { Injectable } from '@nestjs/common';
import { SUPPORT_GRANTABLE_PERMISSIONS } from '@lumio/permissions';
import type { Prisma, SupportAccessStatus } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import { AccessControlService } from '../common/auth/access-control.service';
import { Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo, HospitalScope } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

const SELECT = {
  id: true, hospitalId: true, status: true, reason: true, permissions: true, requestedMinutes: true, requestedAt: true, decidedAt: true, expiresAt: true, revokedAt: true,
  hospital: { select: { name: true, code: true } },
  requestedBy: { select: { id: true, fullName: true, email: true } },
  approvedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.SupportAccessGrantSelect;
type Row = Prisma.SupportAccessGrantGetPayload<{ select: typeof SELECT }>;

/** Effective status: an approved grant past its end time is EXPIRED even before the sweep marks it. */
export function effectiveStatus(g: { status: SupportAccessStatus; expiresAt: Date | null }, now = new Date()): SupportAccessStatus | 'ACTIVE' {
  if (g.status === 'APPROVED') return g.expiresAt && g.expiresAt > now ? 'ACTIVE' : 'EXPIRED';
  return g.status;
}

/**
 * Lumio support engineers reach a hospital only through a request the hospital approves:
 * limited to non-clinical permissions, at most 8 hours, never self-approved, revocable at any
 * time by either side, and every use audited (PermissionsGuard records `support_access.used`).
 */
@Injectable()
export class SupportAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessControlService,
  ) {}

  private view(g: Row) {
    return {
      id: g.id,
      hospital: { id: g.hospitalId, name: g.hospital.name, code: g.hospital.code },
      status: effectiveStatus(g),
      reason: g.reason,
      permissions: g.permissions,
      requestedBy: { id: g.requestedBy.id, name: g.requestedBy.fullName, email: g.requestedBy.email },
      approvedBy: g.approvedBy ? { id: g.approvedBy.id, name: g.approvedBy.fullName } : null,
      requestedAt: g.requestedAt,
      decidedAt: g.decidedAt,
      expiresAt: g.expiresAt,
      revokedAt: g.revokedAt,
      requestedMinutes: g.requestedMinutes,
    };
  }

  private checkGrantable(perms: string[]) {
    const bad = perms.filter((p) => !SUPPORT_GRANTABLE_PERMISSIONS.has(p));
    if (bad.length) throw Errors.badRequest(`Support access cannot include: ${bad.join(', ')}`, 'PERMISSION_NOT_GRANTABLE', { permissions: bad });
  }

  async request(actor: AuthContext, input: { hospitalId: string; reason: string; permissions: string[]; durationMinutes: number }, client: ClientInfo) {
    const perms = [...new Set(input.permissions)];
    this.checkGrantable(perms);
    const hospital = await this.prisma.hospital.findUnique({ where: { id: input.hospitalId }, select: { id: true, organizationId: true, status: true } });
    if (!hospital) throw Errors.notFound('Hospital');
    if (hospital.status !== 'ACTIVE') throw Errors.conflict('This hospital is not active', 'HOSPITAL_NOT_ACTIVE');
    const open = await this.prisma.supportAccessGrant.findFirst({
      where: { hospitalId: hospital.id, requestedById: actor.userId, OR: [{ status: 'REQUESTED' }, { status: 'APPROVED', expiresAt: { gt: new Date() } }] },
      select: { id: true },
    });
    if (open) throw Errors.conflict('You already have an open support request for this hospital', 'SUPPORT_REQUEST_OPEN');
    return this.prisma.$transaction(async (tx) => {
      const g = await tx.supportAccessGrant.create({
        data: { hospitalId: hospital.id, requestedById: actor.userId, reason: input.reason, permissions: perms, requestedMinutes: input.durationMinutes },
        select: SELECT,
      });
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'support_access.requested', entityType: 'SupportAccessGrant', entityId: g.id, hospitalId: hospital.id, organizationId: hospital.organizationId, accessVia: 'platform', metadata: { permissions: perms, durationMinutes: input.durationMinutes }, ...client },
        tx,
      );
      return this.view(g);
    });
  }

  async listForPlatform(actor: AuthContext, status?: string) {
    const rows = await this.prisma.supportAccessGrant.findMany({ where: { requestedById: actor.userId }, orderBy: { requestedAt: 'desc' }, take: 200, select: SELECT });
    return rows.map((g) => this.view(g)).filter((g) => !status || g.status === status);
  }

  async listForHospital(scope: HospitalScope, status?: string) {
    const rows = await this.prisma.supportAccessGrant.findMany({ where: { hospitalId: scope.hospitalId }, orderBy: { requestedAt: 'desc' }, take: 200, select: SELECT });
    return rows.map((g) => this.view(g)).filter((g) => !status || g.status === status);
  }

  private async load(hospitalId: string, id: string) {
    const g = await this.prisma.supportAccessGrant.findFirst({ where: { id, hospitalId }, select: SELECT });
    if (!g) throw Errors.notFound('Support request');
    return g;
  }

  async approve(scope: HospitalScope, actor: AuthContext, id: string, input: { permissions?: string[]; durationMinutes?: number }, client: ClientInfo) {
    const g = await this.load(scope.hospitalId, id);
    if (g.status !== 'REQUESTED') throw Errors.conflict('This request has already been decided', 'SUPPORT_REQUEST_DECIDED');
    if (g.requestedBy.id === actor.userId) throw Errors.forbidden('You cannot approve your own request', 'SELF_APPROVAL');
    if (scope.via !== 'membership' && scope.via !== 'organization') throw Errors.forbidden('Support access cannot approve support access', 'SUPPORT_CANNOT_APPROVE');
    const perms = input.permissions ? [...new Set(input.permissions)] : g.permissions;
    const notRequested = perms.filter((p) => !g.permissions.includes(p));
    if (notRequested.length) throw Errors.badRequest('Approval can only narrow what was requested', 'NOT_REQUESTED', { permissions: notRequested });
    this.checkGrantable(perms);
    const notHeld = perms.filter((p) => !scope.permissions.has(p));
    if (notHeld.length) throw Errors.forbidden(`You cannot grant permissions you do not hold: ${notHeld.join(', ')}`, 'PERMISSION_NOT_HELD');
    const minutes = input.durationMinutes ?? g.requestedMinutes;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.supportAccessGrant.updateMany({
        where: { id, status: 'REQUESTED' },
        data: { status: 'APPROVED', approvedById: actor.userId, decidedAt: now, expiresAt: new Date(now.getTime() + minutes * 60_000), permissions: perms },
      });
      if (res.count !== 1) throw Errors.conflict('This request has already been decided', 'SUPPORT_REQUEST_DECIDED');
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'support_access.approved', entityType: 'SupportAccessGrant', entityId: id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, metadata: { permissions: perms, durationMinutes: minutes, requestedBy: g.requestedBy.id }, ...client },
        tx,
      );
      return this.view(await tx.supportAccessGrant.findUniqueOrThrow({ where: { id }, select: SELECT }));
    });
  }

  async reject(scope: HospitalScope, actor: AuthContext, id: string, reason: string, client: ClientInfo) {
    const g = await this.load(scope.hospitalId, id);
    if (g.status !== 'REQUESTED') throw Errors.conflict('This request has already been decided', 'SUPPORT_REQUEST_DECIDED');
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.supportAccessGrant.updateMany({ where: { id, status: 'REQUESTED' }, data: { status: 'REJECTED', decidedAt: new Date() } });
      if (res.count !== 1) throw Errors.conflict('This request has already been decided', 'SUPPORT_REQUEST_DECIDED');
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'support_access.rejected', entityType: 'SupportAccessGrant', entityId: id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, metadata: { reason }, ...client },
        tx,
      );
      return this.view(await tx.supportAccessGrant.findUniqueOrThrow({ where: { id }, select: SELECT }));
    });
  }

  /** Ends a request or an active grant now. The hospital (any approver) or the requester may do it. */
  async revoke(id: string, by: { actor: AuthContext; hospitalId?: string; scopeVia?: string }, reason: string, client: ClientInfo) {
    const g = await this.prisma.supportAccessGrant.findFirst({ where: { id, ...(by.hospitalId ? { hospitalId: by.hospitalId } : { requestedById: by.actor.userId }) }, select: SELECT });
    if (!g) throw Errors.notFound('Support request');
    const st = effectiveStatus(g);
    if (st !== 'REQUESTED' && st !== 'ACTIVE') throw Errors.conflict('This support access has already ended', 'SUPPORT_ACCESS_ENDED');
    const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: g.hospitalId }, select: { organizationId: true } });
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.supportAccessGrant.updateMany({ where: { id, status: g.status }, data: { status: 'REVOKED', revokedAt: new Date() } });
      if (res.count !== 1) throw Errors.conflict('This support access has already ended', 'SUPPORT_ACCESS_ENDED');
      await this.audit.record(
        { actorType: 'USER', actorUserId: by.actor.userId, action: 'support_access.revoked', entityType: 'SupportAccessGrant', entityId: id, hospitalId: g.hospitalId, organizationId: hospital.organizationId, accessVia: by.scopeVia ?? 'platform', metadata: { reason, wasStatus: st }, ...client },
        tx,
      );
      return this.view(await tx.supportAccessGrant.findUniqueOrThrow({ where: { id }, select: SELECT }));
    });
  }

  /** Marks approved grants past their end time as EXPIRED (access already stopped at expiresAt). */
  async sweepExpired(now = new Date()) {
    return (await this.prisma.supportAccessGrant.updateMany({ where: { status: 'APPROVED', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } })).count;
  }

  /** For the platform: hospitals a support engineer may ask for (no patient data). */
  async hospitals() {
    return this.prisma.hospital.findMany({ where: { status: 'ACTIVE' }, orderBy: { name: 'asc' }, select: { id: true, name: true, code: true } });
  }

  /** Used by tests and the platform screen: what the access check resolves right now. */
  async effectivePermissions(userId: string, hospitalId: string) {
    const r = await this.access.hospitalAccess(userId, hospitalId);
    return { via: r.via, permissions: [...r.permissions].sort() };
  }
}
