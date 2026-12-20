import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createStaffSchema, mfaResetSchema, paginationSchema, type MfaResetInput } from '@lumio/validation';
import { z } from 'zod';
import { Authenticated, CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { StaffService } from './staff.service';

const roleBodySchema = z.object({ roleCode: z.string().min(2).max(60) });

@ApiTags('staff')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @HospitalAccess('staff.read')
  @ApiZodQuery(paginationSchema)
  list(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(paginationSchema) q: z.output<typeof paginationSchema>) {
    return this.staff.list(scope, q.page, q.pageSize);
  }

  @Post()
  @HospitalAccess('staff.manage')
  @ApiZodBody(createStaffSchema)
  create(
    @Param('hospitalId') _h: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(createStaffSchema) body: z.output<typeof createStaffSchema>,
    @ReqCtx() req: AppRequest,
  ) {
    return this.staff.create(scope, auth, body, clientInfo(req));
  }

  @Post(':staffId/roles')
  @HospitalAccess('staff.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiZodBody(roleBodySchema)
  grantRole(
    @Param('hospitalId') _h: string,
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(roleBodySchema) body: z.output<typeof roleBodySchema>,
    @ReqCtx() req: AppRequest,
  ) {
    return this.staff.grantRole(scope, auth, staffId, body.roleCode, clientInfo(req));
  }

  @Delete(':staffId/roles/:roleCode')
  @HospitalAccess('staff.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeRole(
    @Param('hospitalId') _h: string,
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @Param('roleCode') roleCode: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    return this.staff.revokeRole(scope, auth, staffId, roleCode, clientInfo(req));
  }

  @Post(':staffId/mfa-reset')
  @HospitalAccess('staff.mfa.reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiZodBody(mfaResetSchema)
  resetMfa(
    @Param('hospitalId') _h: string,
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(mfaResetSchema) body: MfaResetInput,
    @ReqCtx() req: AppRequest,
  ) {
    return this.staff.resetMfa(scope, auth, staffId, body.reason, clientInfo(req));
  }

  @Post(':staffId/deactivate')
  @HospitalAccess('staff.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  deactivate(
    @Param('hospitalId') _h: string,
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    return this.staff.deactivate(scope, auth, staffId, clientInfo(req));
  }
}

@ApiTags('staff')
@ApiBearerAuth()
@Controller('roles')
export class RolesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Authenticated()
  async list(@CurrentAuth() auth: AuthContext) {
    if (auth.userType === 'PATIENT') throw Errors.forbidden();
    const roles = await this.prisma.role.findMany({
      orderBy: { name: 'asc' },
      include: { permissions: { select: { permission: { select: { code: true } } } } },
    });
    return roles.map((r) => ({
      code: r.code, name: r.name, scope: r.scope, description: r.description, requiresMfa: r.requiresMfa,
      permissions: r.permissions.map((p) => p.permission.code).sort(),
    }));
  }
}
