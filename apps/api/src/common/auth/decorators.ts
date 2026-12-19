import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@lumio/permissions';
import type { AppRequest, AuthContext, HospitalScope } from '../http/request-context';
import { Errors } from '../http/app-exception';

export const IS_PUBLIC = 'lumio:isPublic';
export const ACCESS_RULE = 'lumio:accessRule';
export const ALLOW_MFA_PENDING = 'lumio:allowMfaPending';

/**
 * How a route is authorized. Every non-public route MUST declare one; the guard rejects routes
 * that do not (fail closed).
 *  - hospital:  `:hospitalId` route param; permissions resolved for that hospital.
 *  - platform:  Lumio platform permissions.
 *  - self:      patient acting on their own records.
 *  - authenticated: any signed-in user; the service performs its own checks.
 */
export type AccessRule =
  | { kind: 'hospital'; permissions: PermissionCode[] }
  | { kind: 'platform'; permissions: PermissionCode[] }
  | { kind: 'self'; permissions: PermissionCode[] }
  | { kind: 'authenticated' };

export const AUTH_THROTTLE = 'lumio:authThrottle';

export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Applies the strict credential-endpoint rate limit (THROTTLE_AUTH_PER_MINUTE per IP). */
export const AuthRateLimit = () => SetMetadata(AUTH_THROTTLE, true);
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING, true);

export const HospitalAccess = (...permissions: PermissionCode[]) =>
  SetMetadata(ACCESS_RULE, { kind: 'hospital', permissions } satisfies AccessRule);
export const PlatformAccess = (...permissions: PermissionCode[]) =>
  SetMetadata(ACCESS_RULE, { kind: 'platform', permissions } satisfies AccessRule);
export const SelfAccess = (...permissions: PermissionCode[]) =>
  SetMetadata(ACCESS_RULE, { kind: 'self', permissions } satisfies AccessRule);
export const Authenticated = () => SetMetadata(ACCESS_RULE, { kind: 'authenticated' } satisfies AccessRule);

export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.auth) throw Errors.unauthorized();
  return req.auth;
});

export const CurrentHospital = createParamDecorator((_: unknown, ctx: ExecutionContext): HospitalScope => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.hospitalScope) throw new Error('CurrentHospital used on a route without @HospitalAccess');
  return req.hospitalScope;
});

export const ReqCtx = createParamDecorator((_: unknown, ctx: ExecutionContext): AppRequest => {
  return ctx.switchToHttp().getRequest<AppRequest>();
});
