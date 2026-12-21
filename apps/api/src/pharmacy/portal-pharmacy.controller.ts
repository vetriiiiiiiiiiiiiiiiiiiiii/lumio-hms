import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { PharmacyService } from './pharmacy.service';

@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalPharmacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pharmacy: PharmacyService,
  ) {}

  @Get('medicines')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'Status of my medicines at the hospital pharmacy' })
  async medicines(@CurrentAuth() auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return this.pharmacy.portalMedicines(account.patientId);
  }
}
