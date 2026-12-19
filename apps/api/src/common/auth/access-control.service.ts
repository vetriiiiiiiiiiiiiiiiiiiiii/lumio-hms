import { Injectable } from '@nestjs/common';
import {
  resolveHospitalPermissions,
  resolveOrganizationPermissions,
  resolvePlatformPermissions,
  type HospitalAccessResult,
  type RoleAssignment,
} from '@lumio/permissions';
import { PrismaService } from '../prisma/prisma.service';

export interface HospitalAccessDetails extends HospitalAccessResult {
  hospital: { id: string; organizationId: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' } | null;
}

/** Loads a user's role assignments and resolves effective permissions (see @lumio/permissions). */
@Injectable()
export class AccessControlService {
  constructor(private readonly prisma: PrismaService) {}

  async loadAssignments(userId: string): Promise<RoleAssignment[]> {
    const rows = await this.prisma.userRole.findMany({
      where: { userId, revokedAt: null },
      select: {
        organizationId: true,
        hospitalId: true,
        role: { select: { code: true, scope: true, permissions: { select: { permission: { select: { code: true } } } } } },
      },
    });
    return rows.map((r) => ({
      roleCode: r.role.code,
      roleScope: r.role.scope,
      permissions: r.role.permissions.map((p) => p.permission.code),
      organizationId: r.organizationId,
      hospitalId: r.hospitalId,
    }));
  }

  async platformPermissions(userId: string): Promise<Set<string>> {
    return resolvePlatformPermissions(await this.loadAssignments(userId));
  }

  async organizationPermissions(userId: string, organizationId: string): Promise<Set<string>> {
    return resolveOrganizationPermissions(await this.loadAssignments(userId), organizationId);
  }

  async selfPermissions(userId: string): Promise<Set<string>> {
    const out = new Set<string>();
    for (const a of await this.loadAssignments(userId)) {
      if (a.roleScope === 'PATIENT') a.permissions.forEach((p) => out.add(p));
    }
    return out;
  }

  async hospitalAccess(userId: string, hospitalId: string): Promise<HospitalAccessDetails> {
    const hospital = await this.prisma.hospital.findUnique({
      where: { id: hospitalId },
      select: { id: true, organizationId: true, status: true },
    });
    if (!hospital) return { hospital: null, hasAccess: false, via: 'none', permissions: new Set() };

    const now = new Date();
    const [assignments, membership, grants] = await Promise.all([
      this.loadAssignments(userId),
      this.prisma.userHospitalAccess.findUnique({
        where: { userId_hospitalId: { userId, hospitalId } },
        select: { status: true },
      }),
      this.prisma.supportAccessGrant.findMany({
        where: { requestedById: userId, hospitalId, status: 'APPROVED', revokedAt: null, expiresAt: { gt: now } },
        select: { hospitalId: true, permissions: true, expiresAt: true },
      }),
    ]);

    const result = resolveHospitalPermissions(
      assignments,
      { hospitalId: hospital.id, organizationId: hospital.organizationId },
      {
        hasActiveMembership: membership?.status === 'ACTIVE',
        supportGrants: grants.map((g) => ({ hospitalId: g.hospitalId, permissions: g.permissions, expiresAt: g.expiresAt! })),
        now,
      },
    );
    return { ...result, hospital };
  }
}
