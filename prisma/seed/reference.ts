import type { PrismaClient } from '@prisma/client';
import { PERMISSION_DEFINITIONS, SYSTEM_ROLES } from '@lumio/permissions';

/**
 * Synchronizes the permission catalogue and system roles from @lumio/permissions.
 * Idempotent: safe to run on every deploy. Removes permissions from system roles that were
 * removed from the catalogue, so the code stays the source of truth.
 */
export async function seedReferenceData(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const p of PERMISSION_DEFINITIONS) {
      await tx.permission.upsert({
        where: { code: p.code },
        create: { code: p.code, scope: p.scope, description: p.description, sensitive: p.sensitive ?? false },
        update: { scope: p.scope, description: p.description, sensitive: p.sensitive ?? false },
      });
    }
    const perms = await tx.permission.findMany({ select: { id: true, code: true } });
    const idByCode = new Map(perms.map((p) => [p.code, p.id]));

    for (const r of SYSTEM_ROLES) {
      const role = await tx.role.upsert({
        where: { code: r.code },
        create: { code: r.code, name: r.name, scope: r.scope, description: r.description, isSystem: true, requiresMfa: r.requiresMfa },
        update: { name: r.name, scope: r.scope, description: r.description, isSystem: true, requiresMfa: r.requiresMfa },
      });
      const wanted = r.permissions.map((code) => {
        const id = idByCode.get(code);
        if (!id) throw new Error(`Role ${r.code} references unknown permission ${code}`);
        return id;
      });
      await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: wanted } } });
      await tx.rolePermission.createMany({
        data: wanted.map((permissionId) => ({ roleId: role.id, permissionId })),
        skipDuplicates: true,
      });
    }
  });
}
