import { Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createOrganizationSchema } from '@lumio/validation';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentAuth, PlatformAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';

@ApiTags('organizations')
@ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @PlatformAccess('platform.organizations.manage')
  list() {
    return this.prisma.organization.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { hospitals: true } } },
    });
  }

  @Post()
  @PlatformAccess('platform.organizations.manage')
  @ApiZodBody(createOrganizationSchema)
  async create(
    @ZodBody(createOrganizationSchema) body: z.output<typeof createOrganizationSchema>,
    @CurrentAuth() auth: AuthContext,
    @ReqCtx() req: AppRequest,
  ) {
    if (await this.prisma.organization.findUnique({ where: { code: body.code } })) {
      throw Errors.conflict('An organization with this code already exists');
    }
    return this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({ data: body });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'organization.created', entityType: 'Organization', entityId: org.id, organizationId: org.id, accessVia: 'platform', ...clientInfo(req) },
        tx,
      );
      return org;
    });
  }
}
