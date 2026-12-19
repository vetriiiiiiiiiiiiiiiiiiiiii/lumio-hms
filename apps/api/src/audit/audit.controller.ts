import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { paginationSchema } from '@lumio/validation';
import { CurrentHospital, HospitalAccess } from '../common/auth/decorators';
import type { HospitalScope } from '../common/http/request-context';
import { ApiZodQuery, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';

const auditQuerySchema = paginationSchema.extend({
  action: z.string().max(100).optional(),
  entityType: z.string().max(100).optional(),
  actorUserId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

@ApiTags('audit')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/audit-logs')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @HospitalAccess('audit.read')
  @ApiZodQuery(auditQuerySchema)
  async list(
    @Param('hospitalId') _hospitalId: string,
    @CurrentHospital() scope: HospitalScope,
    @ZodQuery(auditQuerySchema) q: z.output<typeof auditQuerySchema>,
  ) {
    const where = {
      hospitalId: scope.hospitalId,
      ...(q.action ? { action: q.action } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}),
      ...(q.from || q.to ? { occurredAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({ where, orderBy: { occurredAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, page: q.page, pageSize: q.pageSize, total };
  }
}
