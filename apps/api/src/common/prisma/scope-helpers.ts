import type { PrismaService } from './prisma.service';
import { dbScope } from './db-scope';

/** Runs `fn` able to see every hospital of the organization (inter-hospital stock transfers). */
export async function acrossOrganization<T>(prisma: PrismaService, organizationId: string, fn: () => Promise<T>): Promise<T> {
  const hospitals = await prisma.hospital.findMany({ where: { organizationId }, select: { id: true } });
  return dbScope.widen(hospitals.map((h) => h.id), fn);
}
