import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { AdmissionsService } from './admissions.service';

/** A patient's own hospital stays; a discharge summary appears only once signed and released. */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalIpdController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly admissions: AdmissionsService,
  ) {}

  @Get('admissions')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My hospital admissions and released discharge summaries' })
  async admissions_(@CurrentAuth() auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return this.admissions.portalAdmissions(account.patientId);
  }
}
