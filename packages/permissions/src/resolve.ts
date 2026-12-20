import { PERMISSIONS } from './catalogue';
import type { RoleScope } from './roles';

/** A role assignment as loaded from the database. */
export interface RoleAssignment {
  roleCode: string;
  roleScope: RoleScope;
  permissions: readonly string[];
  organizationId: string | null;
  hospitalId: string | null;
}

export interface HospitalTarget {
  hospitalId: string;
  organizationId: string;
}

export interface SupportGrant {
  hospitalId: string;
  permissions: readonly string[];
  expiresAt: Date;
}

export interface HospitalAccessResult {
  /** Whether the user may operate in this hospital at all. */
  hasAccess: boolean;
  /** How access was obtained (for audit). */
  via: 'membership' | 'organization' | 'support' | 'none';
  permissions: Set<string>;
}

function scopeOf(code: string) {
  return PERMISSIONS.get(code)?.scope;
}

/**
 * Computes the permissions a user holds *inside one hospital*.
 *
 * Rules (see docs/RBAC_MATRIX.md):
 *  - Hospital-scoped role assignments count only for the hospital they were granted in, and only
 *    while the user has an active membership of that hospital.
 *  - Organization-scoped assignments count for every hospital of that organization.
 *  - Platform roles never contribute hospital or clinical permissions.
 *  - Active, unexpired support grants contribute the permissions they list, limited to
 *    SUPPORT_GRANTABLE_PERMISSIONS (no patient or clinical data, whatever the grant row says).
 *  - PATIENT roles never contribute hospital permissions.
 */
export function resolveHospitalPermissions(
  assignments: readonly RoleAssignment[],
  target: HospitalTarget,
  opts: { hasActiveMembership: boolean; supportGrants?: readonly SupportGrant[]; now?: Date },
): HospitalAccessResult {
  const permissions = new Set<string>();
  let via: HospitalAccessResult['via'] = 'none';
  const now = opts.now ?? new Date();

  for (const a of assignments) {
    if (a.roleScope === 'HOSPITAL' && a.hospitalId === target.hospitalId && opts.hasActiveMembership) {
      a.permissions.filter((p) => scopeOf(p) === 'HOSPITAL').forEach((p) => permissions.add(p));
      via = 'membership';
    } else if (a.roleScope === 'ORGANIZATION' && a.organizationId === target.organizationId) {
      a.permissions
        .filter((p) => scopeOf(p) === 'HOSPITAL' || scopeOf(p) === 'ORGANIZATION')
        .forEach((p) => permissions.add(p));
      if (via === 'none') via = 'organization';
    }
  }

  for (const g of opts.supportGrants ?? []) {
    if (g.hospitalId === target.hospitalId && g.expiresAt > now) {
      g.permissions.filter((p) => scopeOf(p) === 'HOSPITAL' && SUPPORT_GRANTABLE_PERMISSIONS.has(p)).forEach((p) => permissions.add(p));
      if (via === 'none') via = 'support';
    }
  }

  return { hasAccess: via !== 'none', via, permissions };
}

/** Platform-level permissions (no hospital context). */
export function resolvePlatformPermissions(assignments: readonly RoleAssignment[]): Set<string> {
  const out = new Set<string>();
  for (const a of assignments) {
    if (a.roleScope !== 'PLATFORM') continue;
    a.permissions.filter((p) => scopeOf(p) === 'PLATFORM').forEach((p) => out.add(p));
  }
  return out;
}

/** Organization-level permissions for a specific organization. */
export function resolveOrganizationPermissions(
  assignments: readonly RoleAssignment[],
  organizationId: string,
): Set<string> {
  const out = new Set<string>();
  for (const a of assignments) {
    if (a.roleScope !== 'ORGANIZATION' || a.organizationId !== organizationId) continue;
    a.permissions.filter((p) => scopeOf(p) === 'ORGANIZATION').forEach((p) => out.add(p));
  }
  return out;
}

export interface AssignableRole {
  code: string;
  scope: RoleScope;
  permissions: readonly string[];
}

/**
 * What a Lumio support engineer may be given in a hospital, for a limited time, after a hospital
 * admin approves: configuration, staff accounts, reports with aggregate figures, the audit log,
 * message delivery and the AI receptionist. Nothing that opens a patient record, a clinical note,
 * a result, a prescription or a bill.
 */
export const SUPPORT_GRANTABLE_PERMISSIONS: ReadonlySet<string> = new Set([
  'hospital.read',
  'department.read',
  'staff.read',
  'reports.read',
  'audit.read',
  'notification.manage',
  'voice_agent.manage',
  'voice_agent.calls.read',
]);

/**
 * Administrative permissions: a role carrying any of these can only be granted by someone who
 * already holds it. Hospital admins onboard clinical staff (a doctor role holds clinical
 * permissions the admin lacks), but nobody can mint administrative power they do not have.
 */
export const ADMINISTRATIVE_PERMISSIONS: ReadonlySet<string> = new Set([
  'staff.manage',
  'staff.mfa.reset',
  'hospital.settings.manage',
  'hospital.support_access.approve',
  'audit.read',
]);

/**
 * Privilege-escalation guard for granting a role inside a hospital:
 *  - the assigner holds `staff.manage` in that hospital,
 *  - the assigner is not changing their own roles,
 *  - the role is hospital-scoped (platform/organization roles are never granted here), and
 *  - every administrative permission the role carries is already held by the assigner.
 * Every grant is audited by the caller.
 */
export function canAssignHospitalRole(
  assigner: { userId: string; permissions: ReadonlySet<string> },
  targetUserId: string | null,
  role: AssignableRole,
): { allowed: true } | { allowed: false; reason: string } {
  if (!assigner.permissions.has('staff.manage')) {
    return { allowed: false, reason: 'Missing permission staff.manage' };
  }
  if (targetUserId !== null && targetUserId === assigner.userId) {
    return { allowed: false, reason: 'You cannot change your own roles' };
  }
  if (role.scope !== 'HOSPITAL') {
    return { allowed: false, reason: `Role ${role.code} cannot be assigned from a hospital context` };
  }
  const missingAdmin = role.permissions.filter(
    (p) => ADMINISTRATIVE_PERMISSIONS.has(p) && !assigner.permissions.has(p),
  );
  if (missingAdmin.length > 0) {
    return { allowed: false, reason: `Role ${role.code} carries administrative permissions you do not hold` };
  }
  return { allowed: true };
}
