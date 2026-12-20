import {
  PERMISSIONS,
  PERMISSION_DEFINITIONS,
  SUPPORT_GRANTABLE_PERMISSIONS,
  SYSTEM_ROLES,
  canAssignHospitalRole,
  resolveHospitalPermissions,
  resolvePlatformPermissions,
  type RoleAssignment,
} from './index';

const role = (code: string, extra: Partial<RoleAssignment> = {}): RoleAssignment => {
  const r = SYSTEM_ROLES.find((x) => x.code === code);
  if (!r) throw new Error(code);
  return { roleCode: r.code, roleScope: r.scope, permissions: r.permissions, organizationId: null, hospitalId: null, ...extra };
};

const A = { hospitalId: 'hosp-a', organizationId: 'org-1' };
const B = { hospitalId: 'hosp-b', organizationId: 'org-1' };
const C = { hospitalId: 'hosp-c', organizationId: 'org-2' };

describe('catalogue integrity', () => {
  it('every role permission exists and matches the role scope', () => {
    for (const r of SYSTEM_ROLES) {
      for (const p of r.permissions) {
        const def = PERMISSIONS.get(p);
        expect(def).toBeDefined();
        if (r.scope === 'HOSPITAL') expect(def?.scope).toBe('HOSPITAL');
        if (r.scope === 'PLATFORM') expect(def?.scope).toBe('PLATFORM');
        if (r.scope === 'PATIENT') expect(def?.scope).toBe('SELF');
      }
    }
  });

  it('platform super admin holds no patient or clinical permission', () => {
    const sa = SYSTEM_ROLES.find((r) => r.code === 'LUMIO_SUPER_ADMIN');
    expect(sa?.permissions.some((p) => /^(patient|consultation|prescription|lab|radiology|nursing)\./.test(p))).toBe(false);
  });
});

describe('resolveHospitalPermissions', () => {
  it('grants hospital role permissions only in the hospital of the assignment', () => {
    const doc = role('DOCTOR', { hospitalId: 'hosp-a' });
    const inA = resolveHospitalPermissions([doc], A, { hasActiveMembership: true });
    const inB = resolveHospitalPermissions([doc], B, { hasActiveMembership: false });
    expect(inA.hasAccess).toBe(true);
    expect(inA.permissions.has('prescription.finalize')).toBe(true);
    expect(inB.hasAccess).toBe(false);
    expect(inB.permissions.size).toBe(0);
  });

  it('requires an active membership for hospital roles', () => {
    const doc = role('DOCTOR', { hospitalId: 'hosp-a' });
    expect(resolveHospitalPermissions([doc], A, { hasActiveMembership: false }).hasAccess).toBe(false);
  });

  it('organization admin covers hospitals of their organization only', () => {
    const oa = role('ORGANIZATION_ADMIN', { organizationId: 'org-1' });
    expect(resolveHospitalPermissions([oa], A, { hasActiveMembership: false }).permissions.has('staff.manage')).toBe(true);
    expect(resolveHospitalPermissions([oa], B, { hasActiveMembership: false }).hasAccess).toBe(true);
    expect(resolveHospitalPermissions([oa], C, { hasActiveMembership: false }).hasAccess).toBe(false);
    expect(resolveHospitalPermissions([oa], A, { hasActiveMembership: false }).permissions.has('patient.clinical.read')).toBe(false);
  });

  it('platform roles grant no hospital access', () => {
    const sa = role('LUMIO_SUPER_ADMIN');
    const res = resolveHospitalPermissions([sa], A, { hasActiveMembership: false });
    expect(res.hasAccess).toBe(false);
    expect(resolvePlatformPermissions([sa]).has('platform.hospitals.manage')).toBe(true);
  });

  it('support grants apply only while unexpired', () => {
    const sa = role('LUMIO_SUPER_ADMIN');
    const now = new Date('2026-01-01T00:00:00Z');
    const grant = { hospitalId: 'hosp-a', permissions: ['hospital.read', 'platform.users.manage'], expiresAt: new Date('2026-01-01T01:00:00Z') };
    const active = resolveHospitalPermissions([sa], A, { hasActiveMembership: false, supportGrants: [grant], now });
    expect(active.via).toBe('support');
    expect([...active.permissions]).toEqual(['hospital.read']);
    const expired = resolveHospitalPermissions([sa], A, { hasActiveMembership: false, supportGrants: [grant], now: new Date('2026-01-01T02:00:00Z') });
    expect(expired.hasAccess).toBe(false);
  });
});

describe('support grants are limited to non-clinical permissions', () => {
  it('drops clinical permissions even when a grant row lists them', () => {
    const sa = role('LUMIO_SUPER_ADMIN');
    const now = new Date('2026-01-01T00:00:00Z');
    const grant = { hospitalId: 'hosp-a', permissions: ['staff.read', 'patient.read', 'prescription.create', 'billing.invoice.read'], expiresAt: new Date('2026-01-01T01:00:00Z') };
    const res = resolveHospitalPermissions([sa], A, { hasActiveMembership: false, supportGrants: [grant], now });
    expect([...res.permissions]).toEqual(['staff.read']);
  });
  it('the allowlist holds only hospital permissions that open no patient data', () => {
    for (const p of SUPPORT_GRANTABLE_PERMISSIONS) {
      expect(PERMISSION_DEFINITIONS.find((d) => d.code === p)?.scope).toBe('HOSPITAL');
      expect(p).not.toMatch(/^(patient|clinical|consultation|prescription|lab|radiology|pharmacy|billing|admission|nursing|vital|report\.review)/);
    }
  });
});

describe('canAssignHospitalRole', () => {
  const admin = { userId: 'u-admin', permissions: resolveHospitalPermissions([role('HOSPITAL_ADMIN', { hospitalId: 'hosp-a' })], A, { hasActiveMembership: true }).permissions };
  const def = (code: string) => SYSTEM_ROLES.find((r) => r.code === code)!;

  it('lets a hospital admin onboard clinical staff', () => {
    expect(canAssignHospitalRole(admin, 'u-new', def('DOCTOR')).allowed).toBe(true);
    expect(canAssignHospitalRole(admin, 'u-new', def('HOSPITAL_ADMIN')).allowed).toBe(true);
  });

  it('blocks self-assignment, non-hospital roles and missing staff.manage', () => {
    expect(canAssignHospitalRole(admin, 'u-admin', def('DOCTOR')).allowed).toBe(false);
    expect(canAssignHospitalRole(admin, 'u-new', def('ORGANIZATION_ADMIN')).allowed).toBe(false);
    expect(canAssignHospitalRole(admin, 'u-new', def('LUMIO_SUPER_ADMIN')).allowed).toBe(false);
    const recep = { userId: 'u-r', permissions: new Set<string>(def('RECEPTIONIST').permissions) };
    expect(canAssignHospitalRole(recep, 'u-new', def('RECEPTIONIST')).allowed).toBe(false);
  });

  it('blocks minting administrative permissions the assigner lacks', () => {
    const partial = { userId: 'u-p', permissions: new Set<string>(['staff.manage']) };
    expect(canAssignHospitalRole(partial, 'u-new', def('HOSPITAL_ADMIN')).allowed).toBe(false);
    expect(canAssignHospitalRole(partial, 'u-new', def('NURSE')).allowed).toBe(true);
  });
});
