import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createDepartmentSchema } from '@lumio/validation';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';

@ApiTags('departments')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/departments')
export class DepartmentsController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @HospitalAccess('department.read')
  list(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope) {
    return this.prisma.department.findMany({ where: { hospitalId: scope.hospitalId }, orderBy: { name: 'asc' } });
  }

  @Post()
  @HospitalAccess('department.manage')
  @ApiZodBody(createDepartmentSchema)
  async create(
    @Param('hospitalId') _h: string,
    @CurrentHospital() scope: HospitalScope,
    @CurrentAuth() auth: AuthContext,
    @ZodBody(createDepartmentSchema) body: z.output<typeof createDepartmentSchema>,
    @ReqCtx() req: AppRequest,
  ) {
    const exists = await this.prisma.department.findUnique({ where: { hospitalId_code: { hospitalId: scope.hospitalId, code: body.code } } });
    if (exists) throw Errors.conflict('A department with this code already exists in this hospital');
    return this.prisma.$transaction(async (tx) => {
      const dept = await tx.department.create({ data: { ...body, hospitalId: scope.hospitalId } });
      await this.audit.record(
        { actorType: 'USER', actorUserId: auth.userId, action: 'department.created', entityType: 'Department', entityId: dept.id, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, ...clientInfo(req) },
        tx,
      );
      return dept;
    });
  }
}
