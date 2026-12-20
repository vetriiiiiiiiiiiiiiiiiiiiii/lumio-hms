import { Injectable } from '@nestjs/common';
import { ADMINISTRATIVE_PERMISSIONS, canAssignHospitalRole } from '@lumio/permissions';
import type { CreateStaffInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { MfaService } from '../auth/mfa.service';
import { Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo, HospitalScope } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { EmailProvider } from '../notifications/email.provider';
import { staffAccessAddedEmail, staffInvitationEmail } from '../notifications/auth-emails';
import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';

const INVITE_TTL_HOURS = 72;

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly authService: AuthService,
    private readonly email: EmailProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly mfa: MfaService,
  ) {}

  /**
   * Resets two-factor sign-in for a staff member of this hospital who lost their phone and codes.
   * Only for people whose access is limited to this hospital and whose administrative permissions
   * the admin also holds; anyone else goes to an organization or Lumio administrator.
   */
  async resetMfa(scope: HospitalScope, actor: AuthContext, staffId: string, reason: string, client: ClientInfo) {
    const staff = await this.findStaff(scope, staffId);
    if (staff.userId === actor.userId) throw Errors.forbidden('You cannot reset your own two-factor sign-in', 'SELF_MFA_RESET');
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: staff.userId },
      select: { userType: true, roles: { where: { revokedAt: null }, select: { hospitalId: true, organizationId: true, role: { select: { code: true, scope: true, permissions: { select: { permission: { select: { code: true } } } } } } } } },
    });
    const elsewhere = user.userType !== 'STAFF' || user.roles.some((r) => r.role.scope !== 'HOSPITAL' || r.hospitalId !== scope.hospitalId);
    if (elsewhere) throw Errors.forbidden('This person also has access outside this hospital. Ask your organization administrator or Lumio support to reset it.', 'MFA_RESET_OUTSIDE_SCOPE');
    const stronger = user.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.code)).filter((p) => ADMINISTRATIVE_PERMISSIONS.has(p) && !scope.permissions.has(p));
    if (stronger.length) throw Errors.forbidden('This person has administrative permissions you do not hold', 'MFA_RESET_DENIED');
    await this.mfa.adminReset(staff.userId, { actorUserId: actor.userId, reason, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, client });
  }

  async list(scope: HospitalScope, page: number, pageSize: number) {
    const where = { hospitalId: scope.hospitalId };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.staff.findMany({
        where,
        orderBy: { user: { fullName: 'asc' } },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          user: {
            select: {
              id: true, fullName: true, email: true, phone: true, status: true, lastLoginAt: true,
              mfa: { select: { enabledAt: true } },
              // Only roles granted in THIS hospital are visible here.
              roles: { where: { hospitalId: scope.hospitalId, revokedAt: null }, select: { role: { select: { code: true, name: true } } } },
            },
          },
          departments: { select: { isPrimary: true, department: { select: { id: true, code: true, name: true } } } },
        },
      }),
      this.prisma.staff.count({ where }),
    ]);
    const items = rows.map((s) => ({
      id: s.id,
      userId: s.user.id,
      fullName: s.user.fullName,
      email: s.user.email,
      phone: s.user.phone,
      accountStatus: s.user.status,
      staffStatus: s.status,
      mfaEnabled: Boolean(s.user.mfa?.enabledAt),
      designation: s.designation,
      employeeCode: s.employeeCode,
      lastLoginAt: s.user.lastLoginAt,
      roles: s.user.roles.map((r) => r.role),
      departments: s.departments.map((d) => ({ ...d.department, isPrimary: d.isPrimary })),
    }));
    return { items, page, pageSize, total };
  }

  async create(scope: HospitalScope, actor: AuthContext, input: CreateStaffInput, client: ClientInfo) {
    const existingUser = await this.prisma.user.findUnique({ where: { email: input.email } });
    // One email for staff and patient: an existing patient account becomes a staff account and keeps its
    // patient profile. Platform (Lumio) accounts stay separate.
    if (existingUser && existingUser.userType === 'PLATFORM') {
      throw Errors.conflict('This email belongs to a Lumio platform account. Use another email.', 'EMAIL_IN_USE_BY_OTHER_ACCOUNT_TYPE');
    }
    if (existingUser && existingUser.status === 'DISABLED') throw Errors.conflict('This account is disabled', 'ACCOUNT_DISABLED');
    if (existingUser) {
      const already = await this.prisma.staff.findUnique({ where: { userId_hospitalId: { userId: existingUser.id, hospitalId: scope.hospitalId } } });
      if (already) throw Errors.conflict('This person is already staff at this hospital', 'STAFF_EXISTS');
    }

    const roles = await this.loadAssignableRoles(scope, actor, existingUser?.id ?? null, input.roleCodes);
    if (input.departmentIds.length) {
      const count = await this.prisma.department.count({ where: { id: { in: input.departmentIds }, hospitalId: scope.hospitalId } });
      if (count !== new Set(input.departmentIds).size) throw Errors.badRequest('One or more departments do not belong to this hospital', 'DEPARTMENT_NOT_IN_HOSPITAL');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      if (existingUser?.userType === 'PATIENT') await tx.user.update({ where: { id: existingUser.id }, data: { userType: 'STAFF' } });
      const user =
        existingUser ??
        (await tx.user.create({
          data: { email: input.email, fullName: input.fullName, phone: input.phone ?? null, userType: 'STAFF', status: 'PENDING' },
        }));
      const staff = await tx.staff.create({
        data: {
          userId: user.id,
          hospitalId: scope.hospitalId,
          designation: input.designation ?? null,
          employeeCode: input.employeeCode ?? null,
          departments: { create: [...new Set(input.departmentIds)].map((departmentId, i) => ({ departmentId, isPrimary: i === 0 })) },
        },
      });
      const hasDefault = await tx.userHospitalAccess.findFirst({ where: { userId: user.id, isDefault: true } });
      await tx.userHospitalAccess.upsert({
        where: { userId_hospitalId: { userId: user.id, hospitalId: scope.hospitalId } },
        create: { userId: user.id, hospitalId: scope.hospitalId, grantedById: actor.userId, isDefault: !hasDefault },
        update: { status: 'ACTIVE', revokedAt: null, grantedById: actor.userId },
      });
      for (const role of roles) {
        await tx.userRole.create({ data: { userId: user.id, roleId: role.id, hospitalId: scope.hospitalId, grantedById: actor.userId } });
      }
      await this.audit.record(
        {
          actorType: 'USER', actorUserId: actor.userId, action: 'staff.created', entityType: 'Staff', entityId: staff.id,
          hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via,
          metadata: { userId: user.id, roles: roles.map((r) => r.code), newUser: !existingUser, ...(existingUser?.userType === 'PATIENT' ? { fromPatientAccount: true } : {}) }, ...client,
        },
        tx,
      );
      return { user, staff, isNewUser: !existingUser };
    });

    let invitationEmailSent = false;
    if (result.isNewUser) {
      const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId }, select: { name: true } });
      const token = await this.authService.createUserToken(result.user.id, 'PASSWORD_RESET', INVITE_TTL_HOURS * 3_600_000);
      const sent = await this.email.send(
        staffInvitationEmail(result.user.email, result.user.fullName, hospital.name, `${this.config.STAFF_APP_URL}/reset-password?token=${token}`, INVITE_TTL_HOURS),
      );
      invitationEmailSent = sent.status === 'SENT';
    } else {
      // An existing account (staff elsewhere, or a patient): tell them, so the change is never silent.
      const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId }, select: { name: true } });
      const sent = await this.email.send(staffAccessAddedEmail(result.user.email, result.user.fullName, hospital.name, this.config.STAFF_APP_URL));
      invitationEmailSent = sent.status === 'SENT';
    }
    return { staffId: result.staff.id, userId: result.user.id, invitationEmailSent };
  }

  async grantRole(scope: HospitalScope, actor: AuthContext, staffId: string, roleCode: string, client: ClientInfo) {
    const staff = await this.findStaff(scope, staffId);
    const [role] = await this.loadAssignableRoles(scope, actor, staff.userId, [roleCode]);
    const existing = await this.prisma.userRole.findFirst({ where: { userId: staff.userId, roleId: role!.id, hospitalId: scope.hospitalId, revokedAt: null } });
    if (existing) throw Errors.conflict('Role already granted', 'ROLE_ALREADY_GRANTED');
    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.create({ data: { userId: staff.userId, roleId: role!.id, hospitalId: scope.hospitalId, grantedById: actor.userId } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'role.granted', entityType: 'User', entityId: staff.userId, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, metadata: { role: roleCode }, ...client },
        tx,
      );
    });
  }

  async revokeRole(scope: HospitalScope, actor: AuthContext, staffId: string, roleCode: string, client: ClientInfo) {
    const staff = await this.findStaff(scope, staffId);
    const [role] = await this.loadAssignableRoles(scope, actor, staff.userId, [roleCode]);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.userRole.updateMany({
        where: { userId: staff.userId, roleId: role!.id, hospitalId: scope.hospitalId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw Errors.notFound('Role assignment');
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'role.revoked', entityType: 'User', entityId: staff.userId, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, metadata: { role: roleCode }, ...client },
        tx,
      );
    });
  }

  /** Deactivating staff suspends their membership: they lose access to this hospital immediately. */
  async deactivate(scope: HospitalScope, actor: AuthContext, staffId: string, client: ClientInfo) {
    const staff = await this.findStaff(scope, staffId);
    if (staff.userId === actor.userId) throw Errors.forbidden('You cannot deactivate yourself', 'SELF_DEACTIVATION');
    await this.prisma.$transaction(async (tx) => {
      await tx.staff.update({ where: { id: staff.id }, data: { status: 'INACTIVE' } });
      await tx.userHospitalAccess.updateMany({
        where: { userId: staff.userId, hospitalId: scope.hospitalId },
        data: { status: 'SUSPENDED', revokedAt: new Date() },
      });
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'staff.deactivated', entityType: 'Staff', entityId: staff.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...client },
        tx,
      );
    });
  }

  /** Staff lookups are always constrained to the verified hospital. */
  private async findStaff(scope: HospitalScope, staffId: string) {
    const staff = await this.prisma.staff.findFirst({ where: { id: staffId, hospitalId: scope.hospitalId } });
    if (!staff) throw Errors.notFound('Staff member');
    return staff;
  }

  private async loadAssignableRoles(scope: HospitalScope, actor: AuthContext, targetUserId: string | null, codes: string[]) {
    const unique = [...new Set(codes)];
    const roles = await this.prisma.role.findMany({
      where: { code: { in: unique } },
      include: { permissions: { select: { permission: { select: { code: true } } } } },
    });
    if (roles.length !== unique.length) throw Errors.badRequest('Unknown role', 'ROLE_UNKNOWN');
    for (const role of roles) {
      const check = canAssignHospitalRole(
        { userId: actor.userId, permissions: scope.permissions },
        targetUserId,
        { code: role.code, scope: role.scope, permissions: role.permissions.map((p) => p.permission.code) },
      );
      if (!check.allowed) throw Errors.forbidden(check.reason, 'ROLE_ASSIGNMENT_DENIED');
    }
    return roles;
  }
}
