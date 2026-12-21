import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { Errors } from '../http/app-exception';
import type { AppRequest } from '../http/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { IS_PUBLIC } from './decorators';

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  typ: 'access';
}

/**
 * Global guard #1: verifies the bearer access token AND that its session is still live.
 * A revoked session is rejected immediately even if the JWT has not expired.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return false;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw Errors.unauthorized();

    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(header.slice(7), {
        secret: this.config.JWT_ACCESS_SECRET,
        algorithms: ['HS256'],
      });
    } catch {
      throw Errors.unauthorized('Your session has expired. Please sign in again.', 'AUTH_TOKEN_INVALID');
    }
    if (claims.typ !== 'access') throw Errors.unauthorized('Invalid token', 'AUTH_TOKEN_INVALID');

    const session = await this.prisma.session.findUnique({
      where: { id: claims.sid },
      select: {
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: {
          select: {
            status: true,
            userType: true,
            mfa: { select: { enabledAt: true } },
            roles: { where: { revokedAt: null, role: { requiresMfa: true } }, select: { id: true }, take: 1 },
          },
        },
      },
    });
    const now = new Date();
    if (!session || session.userId !== claims.sub || session.revokedAt || session.expiresAt <= now) {
      throw Errors.unauthorized('Your session has ended. Please sign in again.', 'AUTH_SESSION_REVOKED');
    }
    if (session.user.status === 'DISABLED') {
      throw Errors.unauthorized('This account is disabled', 'AUTH_ACCOUNT_DISABLED');
    }

    req.auth = {
      userId: claims.sub,
      sessionId: claims.sid,
      userType: session.user.userType,
      mfaEnrollmentRequired:
        this.config.ENFORCE_PRIVILEGED_MFA && session.user.roles.length > 0 && !session.user.mfa?.enabledAt,
      ...(profileHeader(req) ? { profileId: profileHeader(req) } : {}),
    };
    return true;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The family profile a portal request is for. A malformed value is refused, never ignored. */
function profileHeader(req: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  const v = req.headers['x-lumio-profile'];
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !UUID.test(v)) throw Errors.badRequest('Unknown patient profile', 'PROFILE_INVALID');
  return v.toLowerCase();
}
