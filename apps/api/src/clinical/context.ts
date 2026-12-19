import type { Prisma } from '@lumio/db';
import type { PermissionCode } from '@lumio/permissions';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { Actor } from '../scheduling/booking.engine';

export type Tx = Prisma.TransactionClient;
export type Db = PrismaService | Tx;

/** Who is acting, where, and as which staff member of this hospital (null for non-staff users). */
export interface ClinicalCtx {
  auth: AuthContext;
  scope: HospitalScope;
  actor: Actor;
  staffId: string | null;
}

export async function buildCtx(prisma: PrismaService, auth: AuthContext, scope: HospitalScope, req: AppRequest): Promise<ClinicalCtx> {
  const staff = await prisma.staff.findUnique({ where: { userId_hospitalId: { userId: auth.userId, hospitalId: scope.hospitalId } }, select: { id: true, status: true } });
  return {
    auth,
    scope,
    actor: { type: 'USER', userId: auth.userId, client: clientInfo(req), accessVia: scope.via },
    staffId: staff && staff.status === 'ACTIVE' ? staff.id : null,
  };
}

export function has(ctx: ClinicalCtx, p: PermissionCode): boolean {
  return ctx.scope.permissions.has(p);
}

export function requireAny(ctx: ClinicalCtx, ...perms: PermissionCode[]): void {
  if (!perms.some((p) => has(ctx, p))) throw Errors.forbidden(`This needs one of: ${perms.join(', ')}`);
}

/** Clinical writes are made by staff members of this hospital (never by platform support access). */
export function requireStaff(ctx: ClinicalCtx): string {
  if (!ctx.staffId) throw Errors.forbidden('Only active staff of this hospital can record clinical information', 'NOT_HOSPITAL_STAFF');
  return ctx.staffId;
}

export const dateOnlyString = (d: Date) => d.toISOString().slice(0, 10);
export const num = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));
