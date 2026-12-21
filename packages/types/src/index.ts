/** Shared API contract types used by the API and all clients. */

export interface ApiErrorBody {
  error: {
    /** Stable machine-readable code, e.g. AUTH_INVALID_CREDENTIALS. */
    code: string;
    message: string;
    statusCode: number;
    requestId?: string;
    details?: unknown;
  };
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  tokenType: 'Bearer';
}

export type LoginResponse =
  | ({ mfaRequired: false } & AuthTokens & { mfaEnrollmentRequired: boolean })
  | { mfaRequired: true; challengeToken: string; /** The account has a passkey it can use for this step. */ passkeyAvailable?: boolean };

export type UserType = 'STAFF' | 'PATIENT' | 'PLATFORM';

export interface MeResponse {
  id: string;
  email: string;
  fullName: string;
  userType: UserType;
  emailVerified: boolean;
  mfaEnabled: boolean;
  /** Unused two-factor recovery codes (0 when two-factor is off). */
  mfaRecoveryCodesRemaining: number;
  mfaEnrollmentRequired: boolean;
  platformPermissions: string[];
  hospitals: Array<{
    hospitalId: string;
    organizationId: string;
    name: string;
    code: string;
    status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
    roles: string[];
    /** Effective permissions in this hospital (for navigation only; the API re-checks every call). */
    permissions: string[];
  }>;
  /** The account holder's own patient profile. */
  patient?: { id: string; globalPatientId: string };
  /** Every patient profile the account manages (holder first, then family members), at most 3. */
  profiles?: PortalProfile[];
}

export type FamilyRelationship = 'SELF' | 'SPOUSE' | 'FATHER' | 'MOTHER' | 'SON' | 'DAUGHTER' | 'BROTHER' | 'SISTER' | 'GRANDPARENT' | 'GRANDCHILD' | 'OTHER';

export interface PortalProfile {
  id: string;
  globalPatientId: string;
  fullName: string;
  relationship: FamilyRelationship;
  /** YYYY-MM-DD */
  dateOfBirth: string;
  gender: string | null;
}

export interface HospitalSummary {
  id: string;
  organizationId: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
  timezone: string;
}
