import type { Prisma } from '@lumio/db';
import type { AuthContext } from '../http/request-context';

/**
 * Which patient profile a portal request is for: the one named by X-Lumio-Profile when it belongs
 * to the signed-in account, else the account holder's own (SELF) profile. A profile of another
 * account simply matches nothing, so callers answer "not found" and reveal nothing about it.
 */
export function portalProfileWhere(auth: AuthContext): Prisma.PatientPortalAccountWhereInput {
  return auth.profileId ? { userId: auth.userId, patientId: auth.profileId } : { userId: auth.userId, relationship: 'SELF' };
}
