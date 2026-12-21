import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Post } from '@nestjs/common';
import { addFamilyProfileSchema, type AddFamilyProfileInput } from '@lumio/validation';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, ReqCtx, SelfAccess } from '../common/auth/decorators';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { PortalProfilesService } from './portal-profiles.service';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

/**
 * Phase 1: patient self-profile. Staff-facing search, duplicate detection and authorized merge
 * arrive in Phase 2 under /hospitals/:hospitalId/patients.
 */
@ApiTags('patients')
@ApiBearerAuth()
@Controller('patients')
export class PatientsController {
  constructor(private readonly prisma: PrismaService, private readonly profiles: PortalProfilesService) {}

  @Get('me/profiles')
  @SelfAccess('self.profile.manage')
  @ApiOperation({ summary: 'The patient profiles this account manages: the holder and up to two family members' })
  listProfiles(@CurrentAuth() auth: AuthContext) {
    return this.profiles.list(auth);
  }

  @Post('me/profiles')
  @SelfAccess('self.profile.manage')
  @ApiOperation({ summary: 'Add a family member who shares this account and its mobile number (3 profiles at most)' })
  @ApiZodBody(addFamilyProfileSchema)
  addProfile(@CurrentAuth() auth: AuthContext, @ZodBody(addFamilyProfileSchema) body: AddFamilyProfileInput, @ReqCtx() req: AppRequest) {
    return this.profiles.add(auth, body, clientInfo(req));
  }

  @Get('me')
  @SelfAccess('self.profile.manage')
  @ApiOperation({ summary: "The signed-in patient's own profile" })
  async me(@CurrentAuth() auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({
      where: portalProfileWhere(auth),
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
