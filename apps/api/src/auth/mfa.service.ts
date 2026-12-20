import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../common/crypto/totp';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { mfaResetEmail } from '../notifications/auth-emails';
import { EmailProvider } from '../notifications/email.provider';

/** Crockford-style alphabet without i, l, o, u: easy to read aloud and type. 32 symbols → 5 bits each. */
const RECOVERY_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
export const RECOVERY_CODE_COUNT = 10;

/** 10 symbols (50 bits) shown as xxxxx-xxxxx. */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(10);
  const raw = [...bytes].map((b) => RECOVERY_ALPHABET[b & 31]).join('');
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

export interface MfaResetContext {
  actorUserId: string;
  reason: string;
  hospitalId?: string;
  organizationId?: string;
  accessVia?: 'membership' | 'organization' | 'support' | 'platform';
  client: ClientInfo;
}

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
    private readonly email: EmailProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Keyed hash: a copy of the database alone is not enough to try codes offline. */
  private hashRecoveryCode(normalized: string): string {
    return createHmac('sha256', Buffer.from(this.config.FIELD_ENCRYPTION_KEY, 'base64')).update(`mfa-recovery:${normalized}`).digest('hex');
  }

  /** Replaces the user's recovery codes with a new set and returns them (shown once). */
  private async newRecoveryCodes(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: this.hashRecoveryCode(c.replace('-', '')) })) });
    return codes;
  }

  async recoveryCodesRemaining(userId: string): Promise<number> {
    return this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
  }

  /** New set of recovery codes; needs a current authenticator code. Old codes stop working. */
  async regenerateRecoveryCodes(userId: string, code: string, client: ClientInfo): Promise<{ recoveryCodes: string[] }> {
    if (!(await this.checkCode(userId, code))) throw Errors.badRequest('The code is incorrect or expired', 'MFA_CODE_INVALID');
    return this.prisma.$transaction(async (tx) => {
      const recoveryCodes = await this.newRecoveryCodes(tx, userId);
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.mfa_recovery_codes_regenerated', entityType: 'User', entityId: userId, ...client }, tx);
      return { recoveryCodes };
    });
  }

  /** Uses one recovery code (normalized: lower case, no dash). Each code works once. */
  async useRecoveryCode(userId: string, normalized: string, client: ClientInfo): Promise<boolean> {
    const mfa = await this.prisma.mfaConfiguration.findUnique({ where: { userId } });
    if (!mfa?.enabledAt) return false;
    return this.prisma.$transaction(async (tx) => {
      // Conditional update: two requests with the same code cannot both succeed.
      const used = await tx.mfaRecoveryCode.updateMany({ where: { userId, codeHash: this.hashRecoveryCode(normalized), usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) return false;
      const remaining = await tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.mfa_recovery_code_used', entityType: 'User', entityId: userId, metadata: { remaining }, ...client }, tx);
      return true;
    });
  }

  /**
   * Administrator-assisted reset for someone who lost their authenticator and recovery codes.
   * The caller has already checked that the actor may do this for this user. Removes the
   * authenticator and codes, ends every session, audits with the reason, and emails the person.
   */
  async adminReset(targetUserId: string, ctx: MfaResetContext): Promise<void> {
    if (targetUserId === ctx.actorUserId) throw Errors.forbidden('You cannot reset your own two-factor sign-in', 'SELF_MFA_RESET');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: targetUserId }, include: { mfa: true } });
    if (!user.mfa) throw Errors.badRequest('This person has not set up two-factor sign-in', 'MFA_NOT_ENABLED');
    await this.prisma.$transaction(async (tx) => {
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: targetUserId } });
      await tx.mfaConfiguration.delete({ where: { userId: targetUserId } });
      // Passkeys go too: the reset is for a lost device, which may be the one holding them.
      const passkeys = await tx.passkeyCredential.deleteMany({ where: { userId: targetUserId } });
      const sessions = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'mfa_reset' } });
      await this.audit.record(
        {
          actorType: 'USER',
          actorUserId: ctx.actorUserId,
          action: 'auth.mfa_reset',
          entityType: 'User',
          entityId: targetUserId,
          hospitalId: ctx.hospitalId,
          organizationId: ctx.organizationId,
          accessVia: ctx.accessVia,
          metadata: { reason: ctx.reason, sessionsEnded: sessions.count, passkeysRemoved: passkeys.count },
          ...ctx.client,
        },
        tx,
      );
    });
    // Outside the transaction: an email failure must not undo the reset.
    await this.email.send(mfaResetEmail(user.email, user.fullName, this.config.STAFF_APP_URL)).catch(() => undefined);
  }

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

  async confirmEnrollment(userId: string, code: string, client: ClientInfo): Promise<{ recoveryCodes: string[] }> {
    const mfa = await this.prisma.mfaConfiguration.findUnique({ where: { userId } });
    if (!mfa) throw Errors.badRequest('Start two-factor setup first', 'MFA_NOT_STARTED');
    if (mfa.enabledAt) throw Errors.conflict('Two-factor authentication is already enabled', 'MFA_ALREADY_ENABLED');
    const step = verifyTotp(this.crypto.decryptField(mfa.secretEncrypted), code);
    if (step === null) throw Errors.badRequest('The code is incorrect or expired', 'MFA_CODE_INVALID');
    return this.prisma.$transaction(async (tx) => {
      await tx.mfaConfiguration.update({ where: { userId }, data: { enabledAt: new Date(), lastUsedStep: step } });
      const recoveryCodes = await this.newRecoveryCodes(tx, userId);
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.mfa_enabled', entityType: 'User', entityId: userId, ...client }, tx);
      return { recoveryCodes };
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
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaConfiguration.delete({ where: { userId } });
      await tx.passkeyCredential.deleteMany({ where: { userId } });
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
