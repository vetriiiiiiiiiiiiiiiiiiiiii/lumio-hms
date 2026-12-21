import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaDisableSchema,
  mfaEnableSchema,
  mfaLoginSchema,
  mfaRecoveryRegenerateSchema,
  patientRegistrationSchema,
  addPatientProfileSchema,
  refreshSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@lumio/validation';
import type { z } from 'zod';
import { AllowMfaPending, Authenticated, AuthRateLimit, CurrentAuth, Public, ReqCtx } from '../common/auth/decorators';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { Errors } from '../common/http/app-exception';
import { assertWebsiteOrigin, clearSessionCookie, cookieName, deliverTokens, readSessionCookie, wantsCookie } from '../common/http/session-cookie';
import { clientInfo, type AppRequest, type AuthContext } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { AuditService } from '../audit/audit.service';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { SessionService } from './session.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('login')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email and password. Returns tokens or an MFA challenge.' })
  @ApiZodBody(loginSchema)
  async login(@ZodBody(loginSchema) body: z.output<typeof loginSchema>, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return deliverTokens(req, res, this.config, await this.auth.login(body, clientInfo(req)));
  }

  @Post('mfa/verify')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete sign-in with a TOTP code or a one-time recovery code' })
  @ApiZodBody(mfaLoginSchema)
  async mfaVerify(@ZodBody(mfaLoginSchema) body: z.output<typeof mfaLoginSchema>, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return deliverTokens(req, res, this.config, await this.auth.completeMfaLogin(body.challengeToken, body.code, clientInfo(req), body.recoveryCode));
  }

  @Post('refresh')
  @Public()
  // Default rate limit, not the sign-in one: the website refreshes on each page load, and a
  // refresh token is a 256-bit random value that cannot be guessed.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate the refresh token and get a new access token (body token, or the website cookie with X-Lumio-Session: cookie)' })
  @ApiZodBody(refreshSchema)
  async refresh(@ZodBody(refreshSchema) body: z.output<typeof refreshSchema>, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (wantsCookie(req) && !body.refreshToken) {
      assertWebsiteOrigin(req, this.config);
      const token = readSessionCookie(req);
      if (!token) throw Errors.unauthorized('Your session has ended. Please sign in again.', 'AUTH_REFRESH_INVALID');
      try {
        return deliverTokens(req, res, this.config, await this.sessions.refresh(token, clientInfo(req)));
      } catch (e) {
        clearSessionCookie(res, this.config, cookieName(req));
        throw e;
      }
    }
    if (!body.refreshToken) throw Errors.badRequest('refreshToken is required', 'VALIDATION_FAILED');
    return deliverTokens(req, res, this.config, await this.sessions.refresh(body.refreshToken, clientInfo(req)));
  }

  @Post('register')
  @Public()
  @AuthRateLimit()
  @ApiOperation({ summary: 'Patient portal self-registration (creates a new global patient ID)' })
  @ApiZodBody(patientRegistrationSchema)
  register(@ZodBody(patientRegistrationSchema) body: z.output<typeof patientRegistrationSchema>, @ReqCtx() req: AppRequest) {
    return this.auth.registerPatient(body, clientInfo(req));
  }

  @Post('me/patient-profile')
  @Authenticated()
  @AuthRateLimit()
  @ApiOperation({ summary: 'Add a patient profile to this (staff or platform) account: one email for both. Needs the current password.' })
  @ApiZodBody(addPatientProfileSchema)
  addPatientProfile(@ZodBody(addPatientProfileSchema) body: z.output<typeof addPatientProfileSchema>, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    return this.auth.addPatientProfile(auth, body, clientInfo(req));
  }

  @Post('password/forgot')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Request a password reset email (always 202)' })
  @ApiZodBody(forgotPasswordSchema)
  async forgot(@ZodBody(forgotPasswordSchema) body: z.output<typeof forgotPasswordSchema>, @ReqCtx() req: AppRequest) {
    await this.auth.forgotPassword(body.email, clientInfo(req));
    return { message: 'If an account exists for this email, a reset link has been sent.' };
  }

  @Post('password/reset')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiZodBody(resetPasswordSchema)
  async reset(@ZodBody(resetPasswordSchema) body: z.output<typeof resetPasswordSchema>, @ReqCtx() req: AppRequest) {
    await this.auth.resetPassword(body.token, body.newPassword, clientInfo(req));
  }

  @Post('verify-email')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiZodBody(verifyEmailSchema)
  async verifyEmail(@ZodBody(verifyEmailSchema) body: z.output<typeof verifyEmailSchema>, @ReqCtx() req: AppRequest) {
    await this.auth.verifyEmail(body.token, clientInfo(req));
  }

  // ─────────────── Authenticated ───────────────

  @Get('me')
  @Authenticated()
  @AllowMfaPending()
  @ApiBearerAuth()
  me(@CurrentAuth() auth: AuthContext) {
    return this.auth.me(auth);
  }

  @Post('verify-email/resend')
  @Authenticated()
  @AuthRateLimit()
  @ApiBearerAuth()
  resendVerification(@CurrentAuth() auth: AuthContext) {
    return this.auth.resendVerification(auth.userId);
  }

  @Post('password/change')
  @Authenticated()
  @AllowMfaPending()
  @AuthRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiZodBody(changePasswordSchema)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @ZodBody(changePasswordSchema) body: z.output<typeof changePasswordSchema>,
    @ReqCtx() req: AppRequest,
  ) {
    await this.auth.changePassword(auth, body.currentPassword, body.newPassword, clientInfo(req));
  }

  @Post('logout')
  @Authenticated()
  @AllowMfaPending()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  async logout(@CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    clearSessionCookie(res, this.config, cookieName(req));
    await this.sessions.revokeSession(auth.sessionId, 'LOGOUT');
    await this.audit.record({ actorType: 'USER', actorUserId: auth.userId, action: 'auth.logout', entityType: 'Session', entityId: auth.sessionId, ...clientInfo(req) });
  }

  @Post('logout-all')
  @Authenticated()
  @AllowMfaPending()
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  async logoutAll(@CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    clearSessionCookie(res, this.config, cookieName(req));
    const revoked = await this.sessions.revokeAllForUser(auth.userId, 'LOGOUT_ALL');
    await this.audit.record({ actorType: 'USER', actorUserId: auth.userId, action: 'auth.logout_all', entityType: 'User', entityId: auth.userId, metadata: { revoked }, ...clientInfo(req) });
    return { revoked };
  }

  @Get('sessions')
  @Authenticated()
  @AllowMfaPending()
  @ApiBearerAuth()
  listSessions(@CurrentAuth() auth: AuthContext) {
    return this.sessions.listActive(auth.userId, auth.sessionId);
  }

  @Delete('sessions/:sessionId')
  @Authenticated()
  @AllowMfaPending()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  async revokeOne(@CurrentAuth() auth: AuthContext, @Param('sessionId', ParseUUIDPipe) sessionId: string, @ReqCtx() req: AppRequest) {
    const mine = (await this.sessions.listActive(auth.userId, auth.sessionId)).some((s) => s.id === sessionId);
    if (!mine) throw Errors.notFound('Session');
    await this.sessions.revokeSession(sessionId, 'USER_REVOKED');
    await this.audit.record({ actorType: 'USER', actorUserId: auth.userId, action: 'auth.session_revoked', entityType: 'Session', entityId: sessionId, ...clientInfo(req) });
  }

  @Get('login-history')
  @Authenticated()
  @AllowMfaPending()
  @ApiBearerAuth()
  loginHistory(@CurrentAuth() auth: AuthContext) {
    return this.auth.loginHistory(auth.userId);
  }

  @Post('mfa/setup')
  @Authenticated()
  @AllowMfaPending()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Start TOTP enrolment; returns the secret and otpauth URI once' })
  mfaSetup(@CurrentAuth() auth: AuthContext) {
    return this.mfa.beginEnrollment(auth.userId);
  }

  @Post('mfa/enable')
  @Authenticated()
  @AllowMfaPending()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Confirm two-factor setup; returns 10 one-time recovery codes, shown only this once' })
  @ApiZodBody(mfaEnableSchema)
  mfaEnable(@CurrentAuth() auth: AuthContext, @ZodBody(mfaEnableSchema) body: z.output<typeof mfaEnableSchema>, @ReqCtx() req: AppRequest) {
    return this.mfa.confirmEnrollment(auth.userId, body.code, clientInfo(req));
  }

  @Post('mfa/recovery-codes')
  @Authenticated()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Replace the recovery codes (needs a current authenticator code); old codes stop working' })
  @ApiZodBody(mfaRecoveryRegenerateSchema)
  mfaRecoveryCodes(@CurrentAuth() auth: AuthContext, @ZodBody(mfaRecoveryRegenerateSchema) body: z.output<typeof mfaRecoveryRegenerateSchema>, @ReqCtx() req: AppRequest) {
    return this.mfa.regenerateRecoveryCodes(auth.userId, body.code, clientInfo(req));
  }

  @Post('mfa/disable')
  @Authenticated()
  @AuthRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiZodBody(mfaDisableSchema)
  async mfaDisable(@CurrentAuth() auth: AuthContext, @ZodBody(mfaDisableSchema) body: z.output<typeof mfaDisableSchema>, @ReqCtx() req: AppRequest) {
    await this.mfa.disable(auth.userId, body.code, body.password, clientInfo(req));
  }
}
