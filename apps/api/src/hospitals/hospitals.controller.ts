import { Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createHospitalSchema, updateHospitalStatusSchema } from '@lumio/validation';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AccessControlService } from '../common/auth/access-control.service';
import { Authenticated, CurrentAuth, CurrentHospital, HospitalAccess, PlatformAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthService } from '../auth/auth.service';

const HOSPITAL_SELECT = {
  id: true, organizationId: true, code: true, name: true, legalName: true, status: true, statusReason: true, abdmHipId: true,
  timezone: true, phone: true, email: true, addressLine1: true, addressLine2: true, city: true, state: true,
  postalCode: true, country: true, createdAt: true, updatedAt: true,
} as const;

@ApiTags('hospitals')
@ApiBearerAuth()
@Controller('hospitals')
export class HospitalsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessControlService,
    private readonly authService: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'Hospitals the caller can work in (all hospitals for platform hospital managers)' })
  async list(@CurrentAuth() auth: AuthContext) {
    const platform = await this.access.platformPermissions(auth.userId);
    if (platform.has('platform.hospitals.manage')) {
      return this.prisma.hospital.findMany({ orderBy: { name: 'asc' }, select: HOSPITAL_SELECT });
    }
    return this.authService.accessibleHospitals(auth.userId);
  }

  @Post()
  @Authenticated()
  @ApiOperation({ summary: 'Create a hospital (platform hospital manager, or organization admin of that organization)' })
  @ApiZodBody(createHospitalSchema)
  async create(
    @ZodBody(createHospitalSchema) body: z.output<typeof createHospitalSchema>,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    const platform = await this.access.platformPermissions(auth.userId);
    const org = await this.access.organizationPermissions(auth.userId, body.organizationId);
    const via = platform.has('platform.hospitals.manage') ? 'platform' : org.has('organization.hospitals.manage') ? 'organization' : null;
    if (!via) throw Errors.forbidden();
    const organization = await this.prisma.organization.findUnique({ where: { id: body.organizationId } });
    if (!organization) throw Errors.notFound('Organization');
    if (await this.prisma.hospital.findUnique({ where: { code: body.code } })) {
      throw Errors.conflict('A hospital with this code already exists');
    }
    return this.prisma.$transaction(async (tx) => {
      const hospital = await tx.hospital.create({ data: body, select: HOSPITAL_SELECT });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'hospital.created', entityType: 'Hospital', entityId: hospital.id, hospitalId: hospital.id, organizationId: hospital.organizationId, accessVia: via, ...clientInfo(req) },
        tx,
      );
      return hospital;
    });
  }

  @Get(':hospitalId')
  @HospitalAccess('hospital.read')
  get(@CurrentHospital() scope: HospitalScope) {
    return this.prisma.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId }, select: HOSPITAL_SELECT });
  }

  @Patch(':hospitalId/status')
  @PlatformAccess('platform.hospitals.manage')
  @ApiOperation({ summary: 'Activate or suspend a hospital (platform only). Suspension blocks all hospital-scoped operations.' })
  @ApiZodBody(updateHospitalStatusSchema)
  async setStatus(
    @Param('hospitalId', ParseUUIDPipe) hospitalId: string,
    @ZodBody(updateHospitalStatusSchema) body: z.output<typeof updateHospitalStatusSchema>,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    const existing = await this.prisma.hospital.findUnique({ where: { id: hospitalId } });
    if (!existing) throw Errors.notFound('Hospital');
    return this.prisma.$transaction(async (tx) => {
      const hospital = await tx.hospital.update({
        where: { id: hospitalId },
        data: { status: body.status, statusReason: body.reason },
        select: HOSPITAL_SELECT,
      });
      await this.audit.record(
        {
          actorType: 'USER', actorUserId: auth.userId, action: 'hospital.status_changed', entityType: 'Hospital', entityId: hospitalId,
          hospitalId, organizationId: hospital.organizationId, accessVia: 'platform',
          metadata: { from: existing.status, to: body.status }, ...clientInfo(req),
        },
        tx,
      );
      return hospital;
    });
  }
}
