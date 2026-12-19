import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AuthTokens } from '@lumio/types';
import { AuditService } from '../audit/audit.service';
import type { AccessTokenClaims } from '../common/auth/jwt-auth.guard';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

const DAY_MS = 86_400_000;

/**
 * Sessions and rotating refresh tokens.
 * - One Session per sign-in, with an absolute expiry.
 * - Each refresh consumes the presented token and issues a new one.
 * - Presenting an already-consumed token revokes the session (token theft detection).
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async createSession(userId: string, client: ClientInfo): Promise<AuthTokens> {
    const now = Date.now();
    const session = await this.prisma.session.create({
      data: {
        userId,
        expiresAt: new Date(now + this.config.SESSION_ABSOLUTE_TTL_DAYS * DAY_MS),
        ipAddress: client.ipAddress,
        userAgent: client.userAgent,
      },
    });
    const refreshToken = await this.issueRefreshToken(session.id, session.expiresAt);
    return this.tokens(userId, session.id, refreshToken);
  }

  async refresh(presented: string, client: ClientInfo): Promise<AuthTokens> {
    const tokenHash = this.crypto.sha256(presented);
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { session: { select: { id: true, userId: true, revokedAt: true, expiresAt: true, user: { select: { status: true } } } } },
    });
    const invalid = () => Errors.unauthorized('Your session has ended. Please sign in again.', 'AUTH_REFRESH_INVALID');
    if (!record) throw invalid();

    const now = new Date();
    const { session } = record;
    if (record.usedAt) {
      await this.revokeTheft(session.id, session.userId, client);
      throw invalid();
    }
    if (record.expiresAt <= now || session.revokedAt || session.expiresAt <= now || session.user.status === 'DISABLED') {
      throw invalid();
    }

    // Conditional update closes the race where the same token is presented twice concurrently.
    const consumed = await this.prisma.refreshToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) {
      await this.revokeTheft(session.id, session.userId, client);
      throw invalid();
    }
    await this.prisma.session.update({ where: { id: session.id }, data: { lastUsedAt: now } });
    const refreshToken = await this.issueRefreshToken(session.id, session.expiresAt);
    return this.tokens(session.userId, session.id, refreshToken);
  }

  async revokeSession(sessionId: string, reason: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
    const res = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    return res.count;
  }

  async listActive(userId: string, currentSessionId: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, createdAt: true, lastUsedAt: true, expiresAt: true, ipAddress: true, userAgent: true },
    });
    return sessions.map((s) => ({ ...s, current: s.id === currentSessionId }));
  }

  private async revokeTheft(sessionId: string, userId: string, client: ClientInfo) {
    await this.revokeSession(sessionId, 'REFRESH_TOKEN_REUSE');
    await this.audit.record({
      actorType: 'USER',
      actorUserId: userId,
      action: 'auth.refresh_token_reuse_detected',
      entityType: 'Session',
      entityId: sessionId,
      outcome: 'DENIED',
      ...client,
    });
  }

  private async issueRefreshToken(sessionId: string, sessionExpiresAt: Date): Promise<string> {
    const token = this.crypto.randomToken();
    const ttl = new Date(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * DAY_MS);
    await this.prisma.refreshToken.create({
      data: {
        sessionId,
        tokenHash: this.crypto.sha256(token),
        expiresAt: ttl < sessionExpiresAt ? ttl : sessionExpiresAt,
      },
    });
    return token;
  }

  private async tokens(userId: string, sessionId: string, refreshToken: string): Promise<AuthTokens> {
    const claims: AccessTokenClaims = { sub: userId, sid: sessionId, typ: 'access' };
    const accessToken = await this.jwt.signAsync(claims, {
      secret: this.config.JWT_ACCESS_SECRET,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      algorithm: 'HS256',
    });
    return { accessToken, refreshToken, expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS, tokenType: 'Bearer' };
  }
}
