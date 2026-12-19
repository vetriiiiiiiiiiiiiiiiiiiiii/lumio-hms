import type { PrismaClient } from '@prisma/client';
import { hash } from 'argon2';

/**
 * Development/pilot bootstrap: one organization, two hospitals, a platform admin and one
 * hospital admin per hospital. Refuses to run in production. Passwords come from the
 * SEED_ADMIN_PASSWORD environment variable; nothing is hard-coded.
 * All seeded admins hold roles that require MFA, so they must enrol on first login.
 */
export async function seedDemoData(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Demo seed is disabled in production (set ALLOW_DEMO_SEED=true for a prototype server)');
  }
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 12) {
    throw new Error('Set SEED_ADMIN_PASSWORD (12+ characters) to seed demo users');
  }
  const passwordHash = await hash(password, { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });

  const org = await prisma.organization.upsert({
    where: { code: 'LUMIO-DEMO' },
    create: { code: 'LUMIO-DEMO', name: 'Lumio Demo Healthcare' },
    update: {},
  });

  const hospitals = await Promise.all(
    [
      { code: 'HOSP-A', name: 'Lumio Demo Hospital A', city: 'Chennai' },
      { code: 'HOSP-B', name: 'Lumio Demo Hospital B', city: 'Coimbatore' },
    ].map((h) =>
      prisma.hospital.upsert({
        where: { code: h.code },
        create: { ...h, organizationId: org.id, state: 'Tamil Nadu' },
        update: {},
      }),
    ),
  );

  const roles = await prisma.role.findMany();
  const roleId = (code: string) => {
    const r = roles.find((x) => x.code === code);
    if (!r) throw new Error(`Run the reference seed first (missing role ${code})`);
    return r.id;
  };

  const upsertUser = (email: string, fullName: string, userType: 'PLATFORM' | 'STAFF') =>
    prisma.user.upsert({
      where: { email },
      create: { email, fullName, userType, status: 'ACTIVE', passwordHash, passwordChangedAt: new Date(), emailVerifiedAt: new Date() },
      update: {},
    });

  const superAdmin = await upsertUser('superadmin@lumio.local', 'Lumio Platform Admin', 'PLATFORM');
  if (!(await prisma.userRole.findFirst({ where: { userId: superAdmin.id, roleId: roleId('LUMIO_SUPER_ADMIN'), revokedAt: null } }))) {
    await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: roleId('LUMIO_SUPER_ADMIN') } });
  }

  for (const h of hospitals) {
    const admin = await upsertUser(`admin.${h.code.toLowerCase()}@lumio.local`, `${h.name} Admin`, 'STAFF');
    await prisma.userHospitalAccess.upsert({
      where: { userId_hospitalId: { userId: admin.id, hospitalId: h.id } },
      create: { userId: admin.id, hospitalId: h.id, isDefault: true },
      update: {},
    });
    await prisma.staff.upsert({
      where: { userId_hospitalId: { userId: admin.id, hospitalId: h.id } },
      create: { userId: admin.id, hospitalId: h.id, designation: 'Hospital Administrator' },
      update: {},
    });
    if (!(await prisma.userRole.findFirst({ where: { userId: admin.id, hospitalId: h.id, roleId: roleId('HOSPITAL_ADMIN'), revokedAt: null } }))) {
      await prisma.userRole.create({ data: { userId: admin.id, roleId: roleId('HOSPITAL_ADMIN'), hospitalId: h.id } });
    }
    for (const d of [
      { code: 'GEN-MED', name: 'General Medicine', type: 'CLINICAL' as const },
      { code: 'CARDIO', name: 'Cardiology', type: 'CLINICAL' as const },
      { code: 'LAB', name: 'Laboratory', type: 'DIAGNOSTIC' as const },
      { code: 'RAD', name: 'Radiology', type: 'DIAGNOSTIC' as const },
      { code: 'PHARM', name: 'Pharmacy', type: 'PHARMACY' as const },
      { code: 'BILL', name: 'Billing', type: 'BILLING' as const },
    ]) {
      await prisma.department.upsert({
        where: { hospitalId_code: { hospitalId: h.id, code: d.code } },
        create: { ...d, hospitalId: h.id },
        update: {},
      });
    }
    await prisma.warehouse.upsert({
      where: { hospitalId_code: { hospitalId: h.id, code: 'PHARM-MAIN' } },
      create: { hospitalId: h.id, code: 'PHARM-MAIN', name: `${h.name} Main Pharmacy`, type: 'PHARMACY' },
      update: {},
    });
  }
  console.log('Demo data ready: 1 organization, 2 hospitals, 1 platform admin, 2 hospital admins.');
}
