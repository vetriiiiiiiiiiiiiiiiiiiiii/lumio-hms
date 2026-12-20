import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { PasskeyChallenge } from '@lumio/db';
import type { LoginResponse } from '@lumio/types';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';

const LINK_TTL_MS = 10 * 60_000;
const SIGN_IN_TTL_MS = 5 * 60_000;
const MAX_PASSKEYS = 10;
/** Letters and digits that are hard to confuse when read aloud or typed. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Passkeys (WebAuthn) as a second sign-in step, next to the authenticator app and recovery codes.
 *
 * A passkey belongs to the website's address (the WebAuthn "relying party"), so every passkey
 * ceremony happens in a browser on the Lumio HMS website:
 *  - Adding one: signed in anywhere, the person confirms with an authenticator code and gets a
 *    one-time website link; the browser creates the passkey there.
 *  - Website sign-in: after the password, the browser signs the challenge directly.
 *  - Hospital app sign-in: the desktop and Android apps are not on the website's address, so the app
 *    opens a one-time link in the system browser, shows a short code, and waits. The person checks
 *    the code matches, approves with the passkey in the browser, and the app collects the session
 *    with a secret only it holds.
 */
@Injectable()
export class PasskeyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private get origin() {
    return new URL(this.config.PUBLIC_PORTAL_URL).origin;
  }
  private get rpId() {
    return new URL(this.config.PUBLIC_PORTAL_URL).hostname;
  }
  private link(token: string) {
    return `${this.origin}/passkey?token=${encodeURIComponent(token)}`;
  }
  /** The library base64url-encodes a string challenge again, so it gets the raw bytes. */
  private bytes(challenge: string) {
    return new Uint8Array(Buffer.from(challenge, 'base64url'));
  }
  private newChallenge() {
    return randomBytes(32).toString('base64url');
  }
  private userCode() {
    const b = randomBytes(6);
    const s = [...b].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
    return `${s.slice(0, 3)}-${s.slice(3)}`;
  }

  async list(userId: string) {
    const rows = await this.prisma.passkeyCredential.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, backedUp: r.backedUp, deviceType: r.deviceType }));
  }

  async count(userId: string) {
    return this.prisma.passkeyCredential.count({ where: { userId } });
  }

  // ───────────── Adding a passkey ─────────────

  /** Needs two-factor sign-in on, and a current authenticator code (proves the person has the device). */
  async startRegistration(userId: string, code: string, client: ClientInfo) {
    const mfa = await this.prisma.mfaConfiguration.findUnique({ where: { userId } });
    if (!mfa?.enabledAt) throw Errors.badRequest('Turn on two-factor sign-in with an authenticator app first', 'MFA_NOT_ENABLED');
    if ((await this.count(userId)) >= MAX_PASSKEYS) throw Errors.conflict(`You can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`, 'PASSKEY_LIMIT');
    if (!(await this.mfa.checkCode(userId, code))) throw Errors.badRequest('The code is incorrect or expired', 'MFA_CODE_INVALID');
    const token = this.crypto.randomToken();
    const row = await this.prisma.passkeyChallenge.create({
      data: { userId, ceremony: 'REGISTER', challenge: this.newChallenge(), linkTokenHash: this.crypto.sha256(token), expiresAt: new Date(Date.now() + LINK_TTL_MS) },
    });
    await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.passkey_link_created', entityType: 'User', entityId: userId, metadata: { requestId: row.id }, ...client });
    return { url: this.link(token), expiresAt: row.expiresAt };
  }

  /** The website page behind a one-time link: what it is for, and the WebAuthn options. */
  async linkOptions(token: string) {
    const row = await this.openLink(token);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId }, include: { passkeys: true } });
    const allow = user.passkeys.map((p) => ({ id: p.credentialId, transports: p.transports as AuthenticatorTransport[] }));
    if (row.ceremony === 'REGISTER') {
      const options = await generateRegistrationOptions({
        rpName: 'Lumio HMS',
        rpID: this.rpId,
        userName: user.email,
        userDisplayName: user.fullName,
        userID: new TextEncoder().encode(user.id),
        challenge: this.bytes(row.challenge),
        attestationType: 'none',
        excludeCredentials: allow,
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        timeout: 120_000,
      });
      return { kind: 'register' as const, email: user.email, expiresAt: row.expiresAt, options };
    }
    if (!allow.length) throw Errors.badRequest('This account has no passkeys', 'PASSKEY_NONE');
    const options = await generateAuthenticationOptions({ rpID: this.rpId, challenge: this.bytes(row.challenge), allowCredentials: allow, userVerification: 'required', timeout: 120_000 });
    return { kind: 'approve' as const, email: user.email, userCode: row.userCode, expiresAt: row.expiresAt, options };
  }

  async finishRegistration(token: string, name: string, response: RegistrationResponseJSON, client: ClientInfo) {
    const row = await this.openLink(token, 'REGISTER');
    let result;
    try {
      result = await verifyRegistrationResponse({ response, expectedChallenge: row.challenge, expectedOrigin: this.origin, expectedRPID: this.rpId, requireUserVerification: true });
    } catch {
      throw Errors.badRequest('The passkey could not be verified. Try again.', 'PASSKEY_INVALID');
    }
    if (!result.verified || !result.registrationInfo) throw Errors.badRequest('The passkey could not be verified. Try again.', 'PASSKEY_INVALID');
    const info = result.registrationInfo;
    return this.prisma.$transaction(async (tx) => {
      await this.use(tx, row);
      if ((await tx.passkeyCredential.count({ where: { userId: row.userId } })) >= MAX_PASSKEYS) throw Errors.conflict(`You can have up to ${MAX_PASSKEYS} passkeys.`, 'PASSKEY_LIMIT');
      if (await tx.passkeyCredential.findUnique({ where: { credentialId: info.credential.id } })) throw Errors.conflict('This passkey is already added', 'PASSKEY_EXISTS');
      const cred = await tx.passkeyCredential.create({
        data: {
          userId: row.userId,
          credentialId: info.credential.id,
          publicKey: Buffer.from(info.credential.publicKey),
          counter: BigInt(info.credential.counter),
          transports: info.credential.transports ?? [],
          deviceType: info.credentialDeviceType,
          backedUp: info.credentialBackedUp,
          name,
        },
      });
      await this.audit.record({ actorType: 'USER', actorUserId: row.userId, action: 'auth.passkey_added', entityType: 'User', entityId: row.userId, metadata: { passkeyId: cred.id, name, deviceType: cred.deviceType }, ...client }, tx);
      return { id: cred.id, name: cred.name };
    });
  }

  async remove(userId: string, id: string, client: ClientInfo) {
    await this.prisma.$transaction(async (tx) => {
      const cred = await tx.passkeyCredential.findFirst({ where: { id, userId } });
      if (!cred) throw Errors.notFound('Passkey');
      await tx.passkeyCredential.delete({ where: { id } });
      await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'auth.passkey_removed', entityType: 'User', entityId: userId, metadata: { passkeyId: id, name: cred.name }, ...client }, tx);
    });
  }

  // ───────────── Website sign-in ─────────────

  async signInOptions(challengeToken: string) {
    const userId = await this.mfa.readChallenge(challengeToken);
    const creds = await this.prisma.passkeyCredential.findMany({ where: { userId } });
    if (!creds.length) throw Errors.badRequest('This account has no passkeys', 'PASSKEY_NONE');
    const row = await this.prisma.passkeyChallenge.create({
      data: { userId, ceremony: 'AUTHENTICATE', challenge: this.newChallenge(), mfaTokenHash: this.crypto.sha256(challengeToken), expiresAt: new Date(Date.now() + SIGN_IN_TTL_MS) },
    });
    return generateAuthenticationOptions({ rpID: this.rpId, challenge: this.bytes(row.challenge), allowCredentials: creds.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] })), userVerification: 'required', timeout: 120_000 });
  }

  async signInVerify(challengeToken: string, response: AuthenticationResponseJSON, client: ClientInfo): Promise<LoginResponse> {
    const userId = await this.mfa.readChallenge(challengeToken);
    return this.auth.completeSecondStep(userId, client, async () => {
      const row = await this.prisma.passkeyChallenge.findFirst({
        where: { userId, ceremony: 'AUTHENTICATE', mfaTokenHash: this.crypto.sha256(challengeToken), usedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      if (!row) return false;
      const ok = await this.verifyAssertion(userId, row.challenge, response);
      if (!ok) return false;
      return this.prisma.$transaction((tx) => this.use(tx, row).then(() => true)).catch(() => false);
    });
  }

  // ───────────── Hospital app sign-in, approved in the browser ─────────────

  async appStart(challengeToken: string) {
    const userId = await this.mfa.readChallenge(challengeToken);
    if (!(await this.count(userId))) throw Errors.badRequest('This account has no passkeys', 'PASSKEY_NONE');
    const token = this.crypto.randomToken();
    const pollSecret = this.crypto.randomToken();
    const row = await this.prisma.passkeyChallenge.create({
      data: {
        userId,
        ceremony: 'APP_SIGN_IN',
        challenge: this.newChallenge(),
        mfaTokenHash: this.crypto.sha256(challengeToken),
        userCode: this.userCode(),
        pollSecretHash: this.crypto.sha256(pollSecret),
        linkTokenHash: this.crypto.sha256(token),
        expiresAt: new Date(Date.now() + SIGN_IN_TTL_MS),
      },
    });
    return { requestId: row.id, pollSecret, userCode: row.userCode!, url: this.link(token), expiresAt: row.expiresAt };
  }

  /** In the browser: the passkey approves the app's sign-in request. The session goes only to the app. */
  async appApprove(token: string, response: AuthenticationResponseJSON, client: ClientInfo) {
    const row = await this.openLink(token, 'APP_SIGN_IN');
    if (row.approvedAt) throw Errors.conflict('This sign-in was already approved', 'PASSKEY_ALREADY_APPROVED');
    if (!(await this.verifyAssertion(row.userId, row.challenge, response))) {
      await this.prisma.loginAudit.create({ data: { userId: row.userId, emailAttempted: '', outcome: 'MFA_FAILED', ipAddress: client.ipAddress, userAgent: client.userAgent } });
      throw Errors.badRequest('The passkey could not be verified. Try again.', 'PASSKEY_INVALID');
    }
    const done = await this.prisma.passkeyChallenge.updateMany({ where: { id: row.id, approvedAt: null, usedAt: null }, data: { approvedAt: new Date() } });
    if (done.count !== 1) throw Errors.conflict('This sign-in was already approved', 'PASSKEY_ALREADY_APPROVED');
    return { approved: true };
  }

  /** The app collects its session once approved. `pending` until then. */
  async appComplete(requestId: string, pollSecret: string, client: ClientInfo): Promise<LoginResponse | { pending: true }> {
    const row = await this.prisma.passkeyChallenge.findUnique({ where: { id: requestId } });
    if (!row || row.ceremony !== 'APP_SIGN_IN' || !row.pollSecretHash || !this.crypto.safeEqual(row.pollSecretHash, this.crypto.sha256(pollSecret))) {
      throw Errors.unauthorized('Sign-in attempt not found. Please sign in again.', 'MFA_CHALLENGE_INVALID');
    }
    if (row.usedAt || row.expiresAt <= new Date()) throw Errors.unauthorized('Sign-in attempt expired. Please sign in again.', 'MFA_CHALLENGE_INVALID');
    if (!row.approvedAt) return { pending: true };
    return this.auth.completeSecondStep(row.userId, client, async () => {
      const used = await this.prisma.passkeyChallenge.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      return used.count === 1;
    });
  }

  // ───────────── Shared ─────────────

  private async openLink(token: string, ceremony?: 'REGISTER' | 'APP_SIGN_IN'): Promise<PasskeyChallenge> {
    const row = await this.prisma.passkeyChallenge.findUnique({ where: { linkTokenHash: this.crypto.sha256(token) } });
    if (!row || (ceremony && row.ceremony !== ceremony) || row.usedAt || row.expiresAt <= new Date()) {
      throw Errors.badRequest('This link has expired or was already used. Start again from the app.', 'PASSKEY_LINK_INVALID');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { status: true } });
    if (user.status === 'DISABLED') throw Errors.forbidden('This account is disabled', 'AUTH_ACCOUNT_DISABLED');
    return row;
  }

  private async use(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], row: PasskeyChallenge) {
    const res = await tx.passkeyChallenge.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (res.count !== 1) throw Errors.badRequest('This link has expired or was already used.', 'PASSKEY_LINK_INVALID');
  }

  /** Verifies a signed challenge against one of the user's passkeys and moves its counter on. */
  private async verifyAssertion(userId: string, challenge: string, response: AuthenticationResponseJSON): Promise<boolean> {
    const cred = await this.prisma.passkeyCredential.findFirst({ where: { userId, credentialId: response.id } });
    if (!cred) return false;
    try {
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: true,
        credential: { id: cred.credentialId, publicKey: new Uint8Array(cred.publicKey), counter: Number(cred.counter), transports: cred.transports as AuthenticatorTransport[] },
      });
      if (!result.verified) return false;
      // Compare-and-set on the counter: a cloned authenticator replaying an old counter loses.
      const moved = await this.prisma.passkeyCredential.updateMany({
        where: { id: cred.id, counter: cred.counter },
        data: { counter: BigInt(result.authenticationInfo.newCounter), lastUsedAt: new Date() },
      });
      return moved.count === 1;
    } catch {
      return false;
    }
  }
}
