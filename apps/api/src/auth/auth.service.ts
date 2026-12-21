import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { nextReadableId, Prisma, type User } from '@lumio/db';
import { normalizePhone } from '@lumio/shared-utils';
import type { LoginResponse, MeResponse } from '@lumio/types';
import type { AddPatientProfileInput, LoginInput, PatientRegistrationInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { AccessControlService } from '../common/auth/access-control.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException, Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { emailVerificationEmail, passwordResetEmail } from '../notifications/auth-emails';
import { EmailProvider } from '../notifications/email.provider';
import { MfaService } from './mfa.service';
import { SessionService } from './session.service';

const RESET_TTL_MINUTES = 30;
const VERIFY_TTL_HOURS = 24;

const invalidCredentials = () =>
  Errors.unauthorized('Email or password is incorrect', 'AUTH_INVALID_CREDENTIALS');
const accountLocked = () =>
  new AppException(HttpStatus.LOCKED, 'AUTH_ACCOUNT_LOCKED', 'Too many failed attempts. Try again later or reset your password.');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly access: AccessControlService,
    private readonly email: EmailProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ───────────────────────────── Sign-in ─────────────────────────────

  /**
   * Staff sign in with their email. Patients may also use the mobile number their account was
   * registered with; that works only when exactly one patient account has the number, so a number
   * shared by two older accounts falls back to the email.
   */
  private async findSignInUser(identifier: string) {
    if (identifier.includes('@')) return this.prisma.user.findUnique({ where: { email: identifier }, include: { mfa: true } });
    const phone = normalizePhone(identifier);
    if (!phone) return null;
    const matches = await this.prisma.user.findMany({ where: { phone, userType: 'PATIENT' }, include: { mfa: true }, take: 2 });
    return matches.length === 1 ? matches[0]! : null;
  }

  async login(input: LoginInput, client: ClientInfo): Promise<LoginResponse> {
    const user = await this.findSignInUser(input.email);
    const logAttempt = (outcome: Parameters<typeof this.loginAudit>[2]) => this.loginAudit(user?.id ?? null, input.email, outcome, client);

    if (!user) {
      await this.crypto.verifyPassword(null, input.password); // constant-time-ish path
      await logAttempt('INVALID_CREDENTIALS');
      throw invalidCredentials();
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await logAttempt('LOCKED');
      throw accountLocked();
    }
    const ok = await this.crypto.verifyPassword(user.passwordHash, input.password);
    if (!ok) {
      await this.registerFailure(user);
      await logAttempt('INVALID_CREDENTIALS');
      throw invalidCredentials();
    }
    if (user.status === 'DISABLED') {
      await logAttempt('DISABLED');
      throw Errors.forbidden('This account is disabled. Contact your administrator.', 'AUTH_ACCOUNT_DISABLED');
    }

    // With two-factor on, failures are cleared only once the second step succeeds; otherwise
    // someone who knows the password could keep guessing codes without ever being locked out.
    const mfaOn = Boolean(user.mfa?.enabledAt);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        ...(mfaOn ? {} : { failedLoginCount: 0, lockedUntil: null }),
        ...(user.passwordHash && this.crypto.passwordNeedsRehash(user.passwordHash)
          ? { passwordHash: await this.crypto.hashPassword(input.password) }
          : {}),
      },
    });

    if (mfaOn) {
      await logAttempt('MFA_REQUIRED');
      const passkeys = await this.prisma.passkeyCredential.count({ where: { userId: user.id } });
      return { mfaRequired: true, challengeToken: await this.mfa.issueChallenge(user.id), ...(passkeys ? { passkeyAvailable: true } : {}) };
    }
    return this.completeLogin(user.id, client, 'SUCCESS');
  }

  async completeMfaLogin(challengeToken: string, code: string | undefined, client: ClientInfo, recoveryCode?: string): Promise<LoginResponse> {
    const userId = await this.mfa.readChallenge(challengeToken);
    return this.completeSecondStep(userId, client, () => (recoveryCode ? this.mfa.useRecoveryCode(userId, recoveryCode, client) : code ? this.mfa.checkCode(userId, code) : Promise.resolve(false)));
  }

  /**
   * The second sign-in step, shared by authenticator codes, recovery codes and passkeys: lock and
   * disabled checks first, then `check`; a failure counts towards the lock.
   */
  async completeSecondStep(userId: string, client: ClientInfo, check: () => Promise<boolean>): Promise<LoginResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.loginAudit(user.id, user.email, 'LOCKED', client);
      throw accountLocked();
    }
    if (user.status === 'DISABLED') throw Errors.forbidden('This account is disabled', 'AUTH_ACCOUNT_DISABLED');
    const ok = await check();
    if (!ok) {
      await this.registerFailure(user);
      await this.loginAudit(user.id, user.email, 'MFA_FAILED', client);
      throw Errors.unauthorized('The code is incorrect or expired', 'MFA_CODE_INVALID');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    return this.completeLogin(user.id, client, 'MFA_SUCCESS');
  }

  private async completeLogin(userId: string, client: ClientInfo, outcome: 'SUCCESS' | 'MFA_SUCCESS'): Promise<LoginResponse> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { lastLoginAt: new Date() },
      include: { mfa: true, roles: { where: { revokedAt: null, role: { requiresMfa: true } }, take: 1 } },
    });
    await this.loginAudit(user.id, user.email, outcome, client);
    const tokens = await this.sessions.createSession(user.id, client);
    return {
      mfaRequired: false,
      ...tokens,
      mfaEnrollmentRequired: this.config.ENFORCE_PRIVILEGED_MFA && user.roles.length > 0 && !user.mfa?.enabledAt,
    };
  }

  /** Atomic increment; locks the account at the configured threshold. */
  private async registerFailure(user: Pick<User, 'id'>): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (updated.failedLoginCount >= this.config.LOGIN_MAX_FAILURES) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + this.config.LOGIN_LOCK_MINUTES * 60_000) },
      });
      await this.audit.record({ actorType: 'SYSTEM', action: 'auth.account_locked', entityType: 'User', entityId: user.id });
    }
  }

  private loginAudit(
    userId: string | null,
    email: string,
    outcome: 'SUCCESS' | 'INVALID_CREDENTIALS' | 'LOCKED' | 'DISABLED' | 'MFA_REQUIRED' | 'MFA_FAILED' | 'MFA_SUCCESS',
    client: ClientInfo,
  ) {
    return this.prisma.loginAudit.create({
      data: { userId, emailAttempted: email.slice(0, 254), outcome, ipAddress: client.ipAddress, userAgent: client.userAgent },
    });
  }

  async loginHistory(userId: string) {
    return this.prisma.loginAudit.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, outcome: true, ipAddress: true, userAgent: true, createdAt: true },
    });
  }

  // ───────────────────────────── Passwords ─────────────────────────────

  /** Always resolves; never reveals whether the account exists. */
  async forgotPassword(email: string, client: ClientInfo): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status === 'DISABLED') return;
    const token = await this.createUserToken(user.id, 'PASSWORD_RESET', RESET_TTL_MINUTES * 60_000);
    const base = user.userType === 'PATIENT' ? this.config.PUBLIC_PORTAL_URL : this.config.STAFF_APP_URL;
    await this.email.send(passwordResetEmail(user.email, user.fullName, `${base}/reset-password?token=${token}`, RESET_TTL_MINUTES));
    await this.audit.record({ actorType: 'SYSTEM', action: 'auth.password_reset_requested', entityType: 'User', entityId: user.id, ...client });
  }

  async resetPassword(token: string, newPassword: string, client: ClientInfo): Promise<void> {
    const record = await this.consumeUserToken(token, 'PASSWORD_RESET');
    const passwordHash = await this.crypto.hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: record.userId } });
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
          // Following an emailed link proves control of the address.
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          status: user.status === 'PENDING' ? 'ACTIVE' : user.status,
        },
      });
      await tx.userToken.updateMany({ where: { userId: user.id, type: 'PASSWORD_RESET', usedAt: null }, data: { usedAt: new Date() } });
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' } });
      await this.audit.record({ actorType: 'USER', actorUserId: user.id, action: 'auth.password_reset', entityType: 'User', entityId: user.id, ...client }, tx);
    });
  }

  async changePassword(auth: AuthContext, currentPassword: string, newPassword: string, client: ClientInfo): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (!(await this.crypto.verifyPassword(user.passwordHash, currentPassword))) {
      throw Errors.badRequest('Current password is incorrect', 'AUTH_INVALID_CREDENTIALS');
    }
    if (await this.crypto.verifyPassword(user.passwordHash, newPassword)) {
      throw Errors.badRequest('Choose a password you have not just used', 'AUTH_PASSWORD_REUSED');
    }
    const passwordHash = await this.crypto.hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } });
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: auth.sessionId } },
        data: { revokedAt: new Date(), revokedReason: 'PASSWORD_CHANGED' },
      });
      await this.audit.record({ actorType: 'USER', actorUserId: user.id, action: 'auth.password_changed', entityType: 'User', entityId: user.id, ...client }, tx);
    });
  }

  // ───────────────────────── Email verification ─────────────────────────

  async verifyEmail(token: string, client: ClientInfo): Promise<void> {
    const record = await this.consumeUserToken(token, 'EMAIL_VERIFICATION');
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } });
      const portal = await tx.patientPortalAccount.findFirst({ where: { userId: user.id, relationship: 'SELF' } });
      if (portal) {
        await tx.patientContact.updateMany({
          where: { patientId: portal.patientId, type: 'EMAIL', normalizedValue: user.email, verifiedAt: null },
          data: { verifiedAt: new Date() },
        });
      }
      await this.audit.record({ actorType: 'USER', actorUserId: user.id, action: 'auth.email_verified', entityType: 'User', entityId: user.id, ...client }, tx);
    });
  }

  async resendVerification(userId: string): Promise<{ sent: boolean }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) throw Errors.conflict('Email is already verified', 'EMAIL_ALREADY_VERIFIED');
    return this.sendVerification(user);
  }

  private async sendVerification(user: Pick<User, 'id' | 'email' | 'fullName'>): Promise<{ sent: boolean }> {
    const token = await this.createUserToken(user.id, 'EMAIL_VERIFICATION', VERIFY_TTL_HOURS * 3_600_000);
    const result = await this.email.send(
      emailVerificationEmail(user.email, user.fullName, `${this.config.PUBLIC_PORTAL_URL}/verify-email?token=${token}`),
    );
    return { sent: result.status === 'SENT' };
  }

  // ─────────────────────── Patient self-registration ───────────────────────

  /**
   * Creates a portal user and a NEW global patient identity in one transaction.
   * Never links or merges with an existing patient record: matching and authorized merging
   * are separate, staff-driven workflows (Phase 2).
   */
  async registerPatient(input: PatientRegistrationInput, client: ClientInfo) {
    const phone = normalizePhone(input.phone);
    if (!phone) throw Errors.badRequest('Enter a valid phone number', 'VALIDATION_FAILED');
    if (new Date(input.dateOfBirth) > new Date()) throw Errors.badRequest('Date of birth cannot be in the future', 'VALIDATION_FAILED');
    const existing = await this.prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
    if (existing) throw Errors.conflict('An account with this email already exists. Sign in (hospital staff can add a patient profile to their account after signing in), or reset your password.', 'AUTH_EMAIL_IN_USE');
    // One account per mobile number: family members are added as profiles of that account.
    if (await this.prisma.user.findFirst({ where: { phone, userType: 'PATIENT' }, select: { id: true } })) {
      throw new AppException(HttpStatus.CONFLICT, 'AUTH_PHONE_IN_USE', 'This mobile number already has an account. Sign in with it, then add family members under “Family”.', [{ path: 'phone', message: 'This mobile number already has an account. Sign in, then add family members under “Family”.' }]);
    }

    const passwordHash = await this.crypto.hashPassword(input.password);
    const patientRole = await this.prisma.role.findUniqueOrThrow({ where: { code: 'PATIENT' } });

    const { user, patient } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: input.email,
          phone,
          fullName: input.fullName,
          userType: 'PATIENT',
          status: 'ACTIVE',
          passwordHash,
          passwordChangedAt: new Date(),
        },
      });
      const patient = await this.createPortalPatient(tx, user, { fullName: input.fullName, dateOfBirth: input.dateOfBirth, phone: input.phone, normalizedPhone: phone }, patientRole.id);
      await this.audit.record(
        { actorType: 'PATIENT', actorUserId: user.id, action: 'patient.registered', entityType: 'Patient', entityId: patient.id, metadata: { source: 'PORTAL' }, ...client },
        tx,
      );
      return { user, patient };
    });

    const verification = await this.sendVerification(user);
    return { globalPatientId: patient.globalPatientId, verificationEmailSent: verification.sent };
  }

  /** A new global patient identity linked to `user` as its portal account (never merged with an existing one). */
  private async createPortalPatient(tx: Prisma.TransactionClient, user: Pick<User, 'id' | 'email'>, d: { fullName: string; dateOfBirth: string; phone: string; normalizedPhone: string }, patientRoleId: string) {
    const patient = await tx.patient.create({
      data: {
        globalPatientId: await nextReadableId(tx, 'PATIENT'),
        fullName: d.fullName,
        dateOfBirth: new Date(`${d.dateOfBirth}T00:00:00Z`),
        registrationSource: 'PORTAL',
        contacts: {
          create: [
            { type: 'PHONE', value: d.phone, normalizedValue: d.normalizedPhone, isPrimary: true },
            { type: 'EMAIL', value: user.email, normalizedValue: user.email, isPrimary: true },
          ],
        },
        consents: { create: { type: 'REGISTRATION_TERMS', status: 'GRANTED', version: this.config.CONSENT_TERMS_VERSION, source: 'PORTAL' } },
      },
    });
    await tx.patientPortalAccount.create({ data: { patientId: patient.id, userId: user.id } });
    await tx.userRole.create({ data: { userId: user.id, roleId: patientRoleId } });
    return patient;
  }

  /**
   * One email for staff and patient: a staff or platform account adds a patient profile to itself,
   * confirmed with its current password. Creates a new patient identity (never merged automatically).
   */
  async addPatientProfile(auth: AuthContext, input: AddPatientProfileInput, client: ClientInfo) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, include: { portalAccounts: { where: { relationship: 'SELF' } } } });
    if (user.portalAccounts.length) throw Errors.conflict('This account already has a patient profile', 'PATIENT_PROFILE_EXISTS');
    if (!(await this.crypto.verifyPassword(user.passwordHash, input.password))) {
      throw Errors.forbidden('The password is not correct', 'AUTH_PASSWORD_INCORRECT');
    }
    const phone = normalizePhone(input.phone);
    if (!phone) throw Errors.badRequest('Enter a valid phone number', 'VALIDATION_FAILED');
    if (new Date(input.dateOfBirth) > new Date()) throw Errors.badRequest('Date of birth cannot be in the future', 'VALIDATION_FAILED');
    const patientRole = await this.prisma.role.findUniqueOrThrow({ where: { code: 'PATIENT' } });
    try {
      const patient = await this.prisma.$transaction(async (tx) => {
        const patient = await this.createPortalPatient(tx, user, { fullName: user.fullName, dateOfBirth: input.dateOfBirth, phone: input.phone, normalizedPhone: phone }, patientRole.id);
        await this.audit.record(
          { actorType: 'USER', actorUserId: user.id, action: 'patient.registered', entityType: 'Patient', entityId: patient.id, metadata: { source: 'PORTAL', linkedToExistingAccount: true, accountType: user.userType }, ...client },
          tx,
        );
        return patient;
      });
      return { globalPatientId: patient.globalPatientId };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('This account already has a patient profile', 'PATIENT_PROFILE_EXISTS');
      throw e;
    }
  }

  // ───────────────────────────── Profile ─────────────────────────────

  async me(auth: AuthContext): Promise<MeResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      include: { mfa: true, portalAccounts: { orderBy: { createdAt: 'asc' }, include: { patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } } } } },
    });
    const assignments = await this.access.loadAssignments(user.id);
    const self = user.portalAccounts.find((a) => a.relationship === 'SELF');
    const platformPermissions = [...(await this.access.platformPermissions(user.id))];
    const hospitals = await this.accessibleHospitals(user.id);
    const accessByHospital = new Map(
      await Promise.all(hospitals.map(async (h) => [h.id, await this.access.hospitalAccess(user.id, h.id)] as const)),
    );
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      userType: user.userType,
      emailVerified: Boolean(user.emailVerifiedAt),
      mfaEnabled: Boolean(user.mfa?.enabledAt),
      mfaRecoveryCodesRemaining: user.mfa?.enabledAt ? await this.mfa.recoveryCodesRemaining(user.id) : 0,
      mfaEnrollmentRequired: auth.mfaEnrollmentRequired,
      platformPermissions,
      hospitals: hospitals.map((h) => ({
        hospitalId: h.id,
        organizationId: h.organizationId,
        name: h.name,
        code: h.code,
        status: h.status,
        roles: accessByHospital.get(h.id)?.via === 'support'
          ? ['SUPPORT_ACCESS']
          : assignments
              .filter((a) => a.hospitalId === h.id || (a.roleScope === 'ORGANIZATION' && a.organizationId === h.organizationId))
              .map((a) => a.roleCode),
        permissions: [...(accessByHospital.get(h.id)?.permissions ?? [])].sort(),
      })),
      ...(self ? { patient: { id: self.patient.id, globalPatientId: self.patient.globalPatientId } } : {}),
      ...(user.portalAccounts.length
        ? {
            profiles: [...user.portalAccounts]
              .sort((a, b) => Number(b.relationship === 'SELF') - Number(a.relationship === 'SELF'))
              .map((a) => ({ id: a.patient.id, globalPatientId: a.patient.globalPatientId, fullName: a.patient.fullName, relationship: a.relationship, dateOfBirth: a.patient.dateOfBirth.toISOString().slice(0, 10), gender: a.patient.gender })),
          }
        : {}),
    };
  }

  /** Hospitals where the user is an active member, administers the organization, or holds approved support access now. */
  async accessibleHospitals(userId: string) {
    const orgIds = (await this.access.loadAssignments(userId))
      .filter((a) => a.roleScope === 'ORGANIZATION' && a.organizationId)
      .map((a) => a.organizationId!);
    return this.prisma.hospital.findMany({
      where: {
        OR: [
          { memberships: { some: { userId, status: 'ACTIVE' } } },
          ...(orgIds.length ? [{ organizationId: { in: orgIds } }] : []),
          { supportGrants: { some: { requestedById: userId, status: 'APPROVED', revokedAt: null, expiresAt: { gt: new Date() } } } },
        ],
      },
      orderBy: { name: 'asc' },
      select: { id: true, organizationId: true, name: true, code: true, status: true, timezone: true },
    });
  }

  // ───────────────────────────── Tokens ─────────────────────────────

  /** Creates a single-use emailed token; previous unused tokens of the same type are invalidated. */
  async createUserToken(userId: string, type: 'PASSWORD_RESET' | 'EMAIL_VERIFICATION', ttlMs: number): Promise<string> {
    const token = this.crypto.randomToken();
    await this.prisma.$transaction([
      this.prisma.userToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.userToken.create({
        data: { userId, type, tokenHash: this.crypto.sha256(token), expiresAt: new Date(Date.now() + ttlMs) },
      }),
    ]);
    return token;
  }

  private async consumeUserToken(token: string, type: 'PASSWORD_RESET' | 'EMAIL_VERIFICATION') {
    const record = await this.prisma.userToken.findUnique({ where: { tokenHash: this.crypto.sha256(token) } });
    const invalid = () => Errors.badRequest('This link is invalid or has expired', 'TOKEN_INVALID');
    if (!record || record.type !== type || record.usedAt || record.expiresAt <= new Date()) throw invalid();
    const consumed = await this.prisma.userToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
    if (consumed.count !== 1) throw invalid();
    return record;
  }
}
