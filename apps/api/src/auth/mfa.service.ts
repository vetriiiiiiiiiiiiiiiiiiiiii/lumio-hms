import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../common/crypto/totp';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

interface ChallengeClaims {
  sub: string;
  typ: 'mfa_challenge';
  jti: string;
}

/** TOTP multi-factor authentication. Secrets are AES-GCM encrypted at rest. */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Starts (or restarts) enrolment. The secret is shown once, here only. */
  async beginEnrollment(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { mfa: true } });
    if (user.mfa?.enabledAt) throw Errors.conflict('Two-factor authentication is already enabled', 'MFA_ALREADY_ENABLED');
    const secret = generateTotpSecret();
    const secretEncrypted = this.crypto.encryptField(secret);
    await this.prisma.mfaConfiguration.upsert({
      where: { userId },
      create: { userId, secretEncrypted },
      update: { secretEncrypted, enabledAt: null, lastUsedStep: null },
    });
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  async confirmEnrollment(userId: string, code: string, client: ClientInfo): Promise<void> {
    const mfa = await this.prisma.mfaConfiguration.findUnique({ where: { userId } });
    if (!mfa) throw Errors.badRequest('Start two-factor setup first', 'MFA_NOT_STARTED');
    if (mfa.enabledAt) throw Errors.conflict('Two-factor authentication is already enabled', 'MFA_ALREADY_ENABLED');
    const step = verifyTotp(this.crypto.decryptField(mfa.secretEncrypted), code);
    if (step === null) throw Errors.badRequest('The code is incorrect or expired', 'MFA_CODE_INVALID');
    await this.prisma.$transaction(async (tx) => {
      await tx.mfaConfiguration.update({ where: { userId }, data: { enabledAt: new Date(), lastUsedStep: step } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.mfa_enabled', entityType: 'User', entityId: userId, ...client }, tx);
    });
  }

  async disable(userId: string, code: string, password: string, client: ClientInfo): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { mfa: true, roles: { where: { revokedAt: null, role: { requiresMfa: true } }, take: 1 } },
    });
    if (!user.mfa?.enabledAt) throw Errors.badRequest('Two-factor authentication is not enabled', 'MFA_NOT_ENABLED');
    if (this.config.ENFORCE_PRIVILEGED_MFA && user.roles.length > 0) {
      throw Errors.forbidden('Your role requires two-factor authentication', 'MFA_REQUIRED_BY_ROLE');
    }
    if (!(await this.crypto.verifyPassword(user.passwordHash, password))) {
      throw Errors.badRequest('Password is incorrect', 'AUTH_INVALID_CREDENTIALS');
    }
    if (!(await this.checkCode(userId, code))) throw Errors.badRequest('The code is incorrect or expired', 'MFA_CODE_INVALID');
    await this.prisma.$transaction(async (tx) => {
      await tx.mfaConfiguration.delete({ where: { userId } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.mfa_disabled', entityType: 'User', entityId: userId, ...client }, tx);
    });
  }

  /** Verifies a TOTP code and records its step to prevent replay. */
  async checkCode(userId: string, code: string): Promise<boolean> {
    const mfa = await this.prisma.mfaConfiguration.findUnique({ where: { userId } });
    if (!mfa?.enabledAt) return false;
    const step = verifyTotp(this.crypto.decryptField(mfa.secretEncrypted), code, { lastUsedStep: mfa.lastUsedStep });
    if (step === null) return false;
    // Conditional update: a concurrent request with the same code cannot also succeed.
    const updated = await this.prisma.mfaConfiguration.updateMany({
      where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step },
    });
    return updated.count === 1;
  }

  issueChallenge(userId: string): Promise<string> {
    const claims: ChallengeClaims = { sub: userId, typ: 'mfa_challenge', jti: randomUUID() };
    return this.jwt.signAsync(claims, { secret: this.config.JWT_MFA_CHALLENGE_SECRET, expiresIn: 300, algorithm: 'HS256' });
  }

  async readChallenge(token: string): Promise<string> {
    try {
      const claims = await this.jwt.verifyAsync<ChallengeClaims>(token, {
        secret: this.config.JWT_MFA_CHALLENGE_SECRET,
        algorithms: ['HS256'],
      });
      if (claims.typ !== 'mfa_challenge') throw new Error('wrong type');
      return claims.sub;
    } catch {
      throw Errors.unauthorized('Sign-in attempt expired. Please sign in again.', 'MFA_CHALLENGE_INVALID');
    }
  }
}
