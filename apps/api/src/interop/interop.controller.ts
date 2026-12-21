import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { clinicalAccessQuerySchema, type ClinicalAccessQuery } from '@lumio/validation';
import { buildCtx } from '../clinical/context';
import { CurrentAuth, CurrentHospital, HospitalAccess, PlatformAccess, ReqCtx, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodQuery, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { InteropService } from './interop.service';

const FHIR_JSON = 'application/fhir+json; charset=utf-8';

@ApiTags('interoperability')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class InteropController {
  constructor(private readonly interop: InteropService, private readonly prisma: PrismaService) {}

  @Get('patients/:patientId/fhir')
  @HospitalAccess('patient.clinical.read')
  @ApiOperation({ summary: "FHIR R4 Bundle of this hospital's records for the patient (care relationship or audited emergency access)" })
  @ApiZodQuery(clinicalAccessQuerySchema)
  async exportPatient(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery,
    @CurrentAuth() auth: AuthContext,
    @CurrentHospital() scope: HospitalScope,
    @ReqCtx() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Content-Type', FHIR_JSON);
    return this.interop.exportForStaff(await buildCtx(this.prisma, auth, scope, req), patientId, q.breakGlassReason);
  }

  @Get('radiology/orders/:orderId/pacs-studies')
  @HospitalAccess('radiology.order.read')
  @ApiOperation({ summary: 'Studies the imaging archive (DICOMweb) holds for this order; { connected: false } when no archive is set up' })
  pacsStudies(@Param('orderId', ParseUUIDPipe) orderId: string, @CurrentHospital() scope: HospitalScope) {
    return this.interop.studiesForOrder(scope.hospitalId, orderId);
  }
}

@ApiTags('interoperability')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalInteropController {
  constructor(private readonly interop: InteropService, private readonly prisma: PrismaService) {}

  @Get('fhir')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My records released to me, from every hospital, as a FHIR R4 Bundle' })
  async mine(@CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    res.setHeader('Content-Type', FHIR_JSON);
    res.setHeader('Content-Disposition', 'attachment; filename="my-health-record.fhir.json"');
    return this.interop.exportForPatient(auth.userId, account.patientId, clientInfo(req));
  }
}

@ApiTags('interoperability')
@ApiBearerAuth()
@Controller('platform/interop')
export class PlatformInteropController {
  constructor(private readonly interop: InteropService) {}

  @Get()
  @PlatformAccess('platform.system.read')
  @ApiOperation({ summary: 'Which interoperability connections are set up (FHIR export, imaging archive, ABDM)' })
  status() {
    return this.interop.status();
  }
}
