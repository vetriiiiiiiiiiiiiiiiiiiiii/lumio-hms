import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  passkeyAppPollSchema,
  passkeyLinkApproveSchema,
  passkeyLinkRegisterSchema,
  passkeyLinkSchema,
  passkeyRegisterStartSchema,
  passkeySignInSchema,
  passkeySignInVerifySchema,
} from '@lumio/validation';
import type { z } from 'zod';
import { Authenticated, AuthRateLimit, CurrentAuth, Public, ReqCtx } from '../common/auth/decorators';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { assertWebsiteOrigin, deliverTokens } from '../common/http/session-cookie';
import { clientInfo, type AppRequest, type AuthContext } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PasskeyService } from './passkey.service';

/** Passkeys as a second sign-in step. Every WebAuthn ceremony runs on the Lumio HMS website. */
@ApiTags('auth')
@Controller('auth/passkeys')
export class PasskeyController {
  constructor(
    private readonly passkeys: PasskeyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @Authenticated()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'My passkeys' })
  list(@CurrentAuth() auth: AuthContext) {
    return this.passkeys.list(auth.userId);
  }

  @Post('register/start')
  @Authenticated()
  @AuthRateLimit()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a one-time website link to add a passkey (needs a current authenticator code)' })
  @ApiZodBody(passkeyRegisterStartSchema)
  start(@ZodBody(passkeyRegisterStartSchema) body: z.output<typeof passkeyRegisterStartSchema>, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    return this.passkeys.startRegistration(auth.userId, body.code, clientInfo(req));
  }

  @Delete(':id')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove one of my passkeys' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    await this.passkeys.remove(auth.userId, id, clientInfo(req));
  }

  // ── One-time website links (from the website only) ──

  @Post('link/options')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Website: what a one-time passkey link is for, with the WebAuthn options' })
  @ApiZodBody(passkeyLinkSchema)
  linkOptions(@ZodBody(passkeyLinkSchema) body: z.output<typeof passkeyLinkSchema>, @ReqCtx() req: AppRequest) {
    assertWebsiteOrigin(req, this.config);
    return this.passkeys.linkOptions(body.token);
  }

  @Post('link/register')
  @Public()
  @AuthRateLimit()
  @ApiOperation({ summary: 'Website: save the passkey the browser created' })
  @ApiZodBody(passkeyLinkRegisterSchema)
  linkRegister(@ZodBody(passkeyLinkRegisterSchema) body: z.output<typeof passkeyLinkRegisterSchema>, @ReqCtx() req: AppRequest) {
    assertWebsiteOrigin(req, this.config);
    return this.passkeys.finishRegistration(body.token, body.name, body.response as unknown as RegistrationResponseJSON, clientInfo(req));
  }

  @Post('link/approve')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Website: approve a hospital-app sign-in with a passkey' })
  @ApiZodBody(passkeyLinkApproveSchema)
  linkApprove(@ZodBody(passkeyLinkApproveSchema) body: z.output<typeof passkeyLinkApproveSchema>, @ReqCtx() req: AppRequest) {
    assertWebsiteOrigin(req, this.config);
    return this.passkeys.appApprove(body.token, body.response as unknown as AuthenticationResponseJSON, clientInfo(req));
  }

  // ── Website sign-in ──

  @Post('sign-in/options')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Website sign-in: WebAuthn options for the second step' })
  @ApiZodBody(passkeySignInSchema)
  signInOptions(@ZodBody(passkeySignInSchema) body: z.output<typeof passkeySignInSchema>, @ReqCtx() req: AppRequest) {
    assertWebsiteOrigin(req, this.config);
    return this.passkeys.signInOptions(body.challengeToken);
  }

  @Post('sign-in/verify')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Website sign-in: finish the second step with a passkey' })
  @ApiZodBody(passkeySignInVerifySchema)
  async signInVerify(@ZodBody(passkeySignInVerifySchema) body: z.output<typeof passkeySignInVerifySchema>, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    assertWebsiteOrigin(req, this.config);
    return deliverTokens(req, res, this.config, await this.passkeys.signInVerify(body.challengeToken, body.response as unknown as AuthenticationResponseJSON, clientInfo(req)));
  }

  // ── Hospital app sign-in, approved in the browser ──

  @Post('app-sign-in/start')
  @Public()
  @AuthRateLimit()
  @ApiOperation({ summary: 'Hospital app: start a passkey sign-in that is approved in the browser' })
  @ApiZodBody(passkeySignInSchema)
  appStart(@ZodBody(passkeySignInSchema) body: z.output<typeof passkeySignInSchema>) {
    return this.passkeys.appStart(body.challengeToken);
  }

  /** Polled every few seconds; the 256-bit poll secret cannot be guessed, so the default rate limit applies. */
  @Post('app-sign-in/complete')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hospital app: collect the session once the browser approved ({ pending: true } until then)' })
  @ApiZodBody(passkeyAppPollSchema)
  appComplete(@ZodBody(passkeyAppPollSchema) body: z.output<typeof passkeyAppPollSchema>, @ReqCtx() req: AppRequest) {
    return this.passkeys.appComplete(body.requestId, body.pollSecret, clientInfo(req));
  }
}
