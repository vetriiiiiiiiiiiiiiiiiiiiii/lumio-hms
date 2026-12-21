import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  sessionId: string;
  userType: 'STAFF' | 'PATIENT' | 'PLATFORM';
  /** True when the user holds an MFA-required role but has not enrolled MFA yet. */
  mfaEnrollmentRequired: boolean;
  /**
   * Patient portal only: which of the account's patient profiles this request is for (the
   * X-Lumio-Profile header). Unset means the account holder's own profile. Always checked against
   * the account's own profiles; see portal-profile.ts.
   */
  profileId?: string;
}

export interface HospitalScope {
  hospitalId: string;
  organizationId: string;
  permissions: ReadonlySet<string>;
  via: 'membership' | 'organization' | 'support';
}

export interface AppRequest extends Request {
  requestId: string;
  auth?: AuthContext;
  hospitalScope?: HospitalScope;
  platformPermissions?: ReadonlySet<string>;
  selfPermissions?: ReadonlySet<string>;
}

export interface ClientInfo {
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string;
}

export function clientInfo(req: AppRequest): ClientInfo {
  const ua = req.headers['user-agent'];
  return {
    ipAddress: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 300) : null,
    requestId: req.requestId,
  };
}
