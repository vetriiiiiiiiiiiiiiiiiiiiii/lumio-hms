import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  emailTestSchema,
  mfaResetSchema,
  platformErrorsSchema,
  platformUserStatusSchema,
  reportRangeSchema,
  staffActivitySchema,
  supportAccessApproveSchema,
  supportAccessDecisionSchema,
  supportAccessListSchema,
  supportAccessRequestSchema,
  updateHospitalSettingsSchema,
} from '@lumio/validation';
import type { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, PlatformAccess, ReqCtx } from '../common/auth/decorators';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { HospitalSettingsService } from './hospital-settings.service';
import { PlatformService } from './platform.service';
import { ReportsService } from './reports.service';
import { SupportAccessService } from './support-access.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('reports')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/reports')
export class HospitalReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('dashboard')
  @HospitalAccess('reports.read')
  @ApiOperation({ summary: 'Hospital dashboard for a date range (default: last 30 days), optionally for one department' })
  @ApiZodQuery(reportRangeSchema)
  dashboard(@CurrentHospital() s: HospitalScope, @ZodQuery(reportRangeSchema) q: z.output<typeof reportRangeSchema>) {
    return this.reports.dashboard(s.hospitalId, q);
  }

  @Get('staff-activity')
  @HospitalAccess('reports.read', 'audit.read')
  @ApiOperation({ summary: 'Actions per staff member from the audit log (counts only)' })
  @ApiZodQuery(staffActivitySchema)
  staffActivity(@CurrentHospital() s: HospitalScope, @ZodQuery(staffActivitySchema) q: z.output<typeof staffActivitySchema>) {
    return this.reports.staffActivity(s.hospitalId, q);
  }
}

@ApiTags('hospitals')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/settings')
export class HospitalSettingsController {
  constructor(private readonly settings: HospitalSettingsService) {}

  @Get()
  @HospitalAccess('hospital.read')
  @ApiOperation({ summary: 'Hospital profile and document settings' })
  get(@CurrentHospital() s: HospitalScope) {
    return this.settings.get(s.hospitalId);
  }

  @Patch()
  @HospitalAccess('hospital.settings.manage')
  @ApiOperation({ summary: 'Change the hospital profile and document settings (status stays platform-only)' })
  @ApiZodBody(updateHospitalSettingsSchema)
  update(@CurrentHospital() s: HospitalScope, @CurrentAuth() a: AuthContext, @ZodBody(updateHospitalSettingsSchema) body: z.output<typeof updateHospitalSettingsSchema>, @ReqCtx() req: AppRequest) {
    return this.settings.update(s, a, body, clientInfo(req));
  }
}

@ApiTags('support access')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/support-access')
export class HospitalSupportAccessController {
  constructor(private readonly support: SupportAccessService) {}

  @Get()
  @HospitalAccess('hospital.support_access.approve')
  @ApiOperation({ summary: 'Support access requests for this hospital' })
  @ApiZodQuery(supportAccessListSchema)
  list(@CurrentHospital() s: HospitalScope, @ZodQuery(supportAccessListSchema) q: z.output<typeof supportAccessListSchema>) {
    return this.support.listForHospital(s, q.status);
  }

  @Post(':grantId/approve')
  @HospitalAccess('hospital.support_access.approve')
  @ApiOperation({ summary: 'Approve a request, optionally narrowing permissions or shortening the window' })
  @ApiZodBody(supportAccessApproveSchema)
  approve(@CurrentHospital() s: HospitalScope, @CurrentAuth() a: AuthContext, @Param('grantId', uuidPipe) id: string, @ZodBody(supportAccessApproveSchema) body: z.output<typeof supportAccessApproveSchema>, @ReqCtx() req: AppRequest) {
    return this.support.approve(s, a, id, body, clientInfo(req));
  }

  @Post(':grantId/reject')
  @HospitalAccess('hospital.support_access.approve')
  @ApiZodBody(supportAccessDecisionSchema)
  reject(@CurrentHospital() s: HospitalScope, @CurrentAuth() a: AuthContext, @Param('grantId', uuidPipe) id: string, @ZodBody(supportAccessDecisionSchema) body: z.output<typeof supportAccessDecisionSchema>, @ReqCtx() req: AppRequest) {
    return this.support.reject(s, a, id, body.reason, clientInfo(req));
  }

  @Post(':grantId/revoke')
  @HospitalAccess('hospital.support_access.approve')
  @ApiOperation({ summary: 'End a request or an active grant now' })
  @ApiZodBody(supportAccessDecisionSchema)
  revoke(@CurrentHospital() s: HospitalScope, @CurrentAuth() a: AuthContext, @Param('grantId', uuidPipe) id: string, @ZodBody(supportAccessDecisionSchema) body: z.output<typeof supportAccessDecisionSchema>, @ReqCtx() req: AppRequest) {
    return this.support.revoke(id, { actor: a, hospitalId: s.hospitalId, scopeVia: s.via }, body.reason, clientInfo(req));
  }
}

@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform')
export class PlatformAdminController {
  constructor(
    private readonly platform: PlatformService,
    private readonly support: SupportAccessService,
  ) {}

  @Get('overview')
  @PlatformAccess('platform.system.read')
  @ApiOperation({ summary: 'Platform-wide counts, usage per hospital and system health (no patient data)' })
  overview() {
    return this.platform.overview();
  }

  @Get('errors')
  @PlatformAccess('platform.system.read')
  @ApiZodQuery(platformErrorsSchema)
  errors(@ZodQuery(platformErrorsSchema) q: z.output<typeof platformErrorsSchema>) {
    return this.platform.errors(q);
  }

  @Get('email-test')
  @PlatformAccess('platform.system.read')
  @ApiOperation({ summary: 'Whether email is configured, and the sender address' })
  emailStatus() {
    return this.platform.emailStatus();
  }

  @Post('email-test')
  @PlatformAccess('platform.system.read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send one test email now and return the provider\'s answer' })
  @ApiZodBody(emailTestSchema)
  testEmail(@CurrentAuth() a: AuthContext, @ZodBody(emailTestSchema) body: z.output<typeof emailTestSchema>, @ReqCtx() req: AppRequest) {
    return this.platform.sendTestEmail(a, body.to, clientInfo(req));
  }

  @Get('users')
  @PlatformAccess('platform.users.manage')
  users() {
    return this.platform.users();
  }

  @Patch('users/:userId/status')
  @PlatformAccess('platform.users.manage')
  @ApiZodBody(platformUserStatusSchema)
  setUserStatus(@CurrentAuth() a: AuthContext, @Param('userId', uuidPipe) id: string, @ZodBody(platformUserStatusSchema) body: z.output<typeof platformUserStatusSchema>, @ReqCtx() req: AppRequest) {
    return this.platform.setUserStatus(a, id, body, clientInfo(req));
  }

  @Post('users/:userId/mfa-reset')
  @PlatformAccess('platform.users.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Reset two-factor sign-in for a staff or platform account (lost phone and codes)' })
  @ApiZodBody(mfaResetSchema)
  resetMfa(@CurrentAuth() a: AuthContext, @Param('userId', uuidPipe) id: string, @ZodBody(mfaResetSchema) body: z.output<typeof mfaResetSchema>, @ReqCtx() req: AppRequest) {
    return this.platform.resetMfa(a, id, body.reason, clientInfo(req));
  }

  @Get('support-access')
  @PlatformAccess('platform.support_access.request')
  @ApiOperation({ summary: 'Your support access requests' })
  @ApiZodQuery(supportAccessListSchema)
  mySupport(@CurrentAuth() a: AuthContext, @ZodQuery(supportAccessListSchema) q: z.output<typeof supportAccessListSchema>) {
    return this.support.listForPlatform(a, q.status);
  }

  @Get('support-access/hospitals')
  @PlatformAccess('platform.support_access.request')
  supportHospitals() {
    return this.support.hospitals();
  }

  @Post('support-access')
  @PlatformAccess('platform.support_access.request')
  @ApiOperation({ summary: 'Ask a hospital for time-boxed, non-clinical support access' })
  @ApiZodBody(supportAccessRequestSchema)
  requestSupport(@CurrentAuth() a: AuthContext, @ZodBody(supportAccessRequestSchema) body: z.output<typeof supportAccessRequestSchema>, @ReqCtx() req: AppRequest) {
    return this.support.request(a, body, clientInfo(req));
  }

  @Post('support-access/:grantId/revoke')
  @PlatformAccess('platform.support_access.request')
  @ApiZodBody(supportAccessDecisionSchema)
  revokeSupport(@CurrentAuth() a: AuthContext, @Param('grantId', uuidPipe) id: string, @ZodBody(supportAccessDecisionSchema) body: z.output<typeof supportAccessDecisionSchema>, @ReqCtx() req: AppRequest) {
    return this.support.revoke(id, { actor: a }, body.reason, clientInfo(req));
  }
}
