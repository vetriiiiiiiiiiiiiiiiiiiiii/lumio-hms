import { PrismaClient } from '@lumio/db';
import { createOrgWithHospitals } from './helpers/factory';

/** Database-level guarantees that must hold even if application code is wrong. */
describe('Database constraints', () => {
  const prisma = new PrismaClient();
  afterAll(() => prisma.$disconnect());

  it('audit log is append-only (UPDATE, DELETE and TRUNCATE rejected)', async () => {
    const row = await prisma.auditLog.create({ data: { actorType: 'SYSTEM', action: 'test.event', entityType: 'Test' } });
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: 'tampered' } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.findUnique({ where: { id: row.id } })).toMatchObject({ action: 'test.event' });
  });

  it('role assignments must match the role scope', async () => {
    const { org, hospitals } = await createOrgWithHospitals(prisma, 1);
    const user = await prisma.user.create({ data: { email: `scope-${Date.now()}@lumio.test`, fullName: 'Scope', userType: 'STAFF' } });
    const role = (code: string) => prisma.role.findUniqueOrThrow({ where: { code } });
    await expect(prisma.userRole.create({ data: { userId: user.id, roleId: (await role('DOCTOR')).id } })).rejects.toThrow(/HOSPITAL role/);
    await expect(prisma.userRole.create({ data: { userId: user.id, roleId: (await role('LUMIO_SUPER_ADMIN')).id, hospitalId: hospitals[0]!.id } })).rejects.toThrow(/PLATFORM/);
    await expect(prisma.userRole.create({ data: { userId: user.id, roleId: (await role('ORGANIZATION_ADMIN')).id, hospitalId: hospitals[0]!.id } })).rejects.toThrow(/ORGANIZATION role/);
    await prisma.userRole.create({ data: { userId: user.id, roleId: (await role('ORGANIZATION_ADMIN')).id, organizationId: org.id } });
  });

  it('prevents duplicate active role assignments', async () => {
    const { hospitals } = await createOrgWithHospitals(prisma, 1);
    const user = await prisma.user.create({ data: { email: `dup-${Date.now()}@lumio.test`, fullName: 'Dup', userType: 'STAFF' } });
    const roleId = (await prisma.role.findUniqueOrThrow({ where: { code: 'NURSE' } })).id;
    const first = await prisma.userRole.create({ data: { userId: user.id, roleId, hospitalId: hospitals[0]!.id } });
    await expect(prisma.userRole.create({ data: { userId: user.id, roleId, hospitalId: hospitals[0]!.id } })).rejects.toThrow();
    await prisma.userRole.update({ where: { id: first.id }, data: { revokedAt: new Date() } });
    await prisma.userRole.create({ data: { userId: user.id, roleId, hospitalId: hospitals[0]!.id } }); // re-grant after revoke is fine
  });

  it('rejects non-normalized emails and inconsistent patient merge state', async () => {
    await expect(prisma.user.create({ data: { email: 'Mixed@Case.test', fullName: 'X', userType: 'STAFF' } })).rejects.toThrow();
    await expect(
      prisma.patient.create({ data: { globalPatientId: `LUM-P-T${Date.now()}`, fullName: 'X', dateOfBirth: new Date('1990-01-01'), registrationSource: 'RECEPTION', status: 'MERGED' } }),
    ).rejects.toThrow();
  });
});
