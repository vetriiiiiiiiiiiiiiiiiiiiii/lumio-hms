import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

/**
 * Phase 1: patient self-profile. Staff-facing search, duplicate detection and authorized merge
 * arrive in Phase 2 under /hospitals/:hospitalId/patients.
 */
@ApiTags('patients')
@ApiBearerAuth()
@Controller('patients')
export class PatientsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  @SelfAccess('self.profile.manage')
  @ApiOperation({ summary: "The signed-in patient's own profile" })
  async me(@CurrentAuth() auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findUnique({
      where: { userId: auth.userId },
      include: {
        patient: {
          select: {
            id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true, status: true,
            addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true, country: true, createdAt: true,
            contacts: { select: { id: true, type: true, value: true, isPrimary: true, verifiedAt: true, name: true, relationship: true } },
            consents: { select: { id: true, type: true, status: true, version: true, grantedAt: true, withdrawnAt: true } },
          },
        },
      },
    });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patient;
  }
}
