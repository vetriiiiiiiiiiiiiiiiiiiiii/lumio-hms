import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { fileResponse } from './diagnostics.controller';
import { InvestigationsService } from './investigations.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** A patient's own released lab and radiology reports. Unreleased results are never returned. */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalDiagnosticsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly investigations: InvestigationsService,
  ) {}

  private async patientId(auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patientId;
  }

  @Get('lab-reports')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My released laboratory reports' })
  async labReports(@CurrentAuth() auth: AuthContext) {
    return this.investigations.portalLabReports(await this.patientId(auth));
  }

  @Get('lab-reports/:id')
  @SelfAccess('self.records.read')
  async labReport(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.investigations.portalLabReport(await this.patientId(auth), id);
  }

  @Get('radiology-reports')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My verified scan reports' })
  async radiologyReports(@CurrentAuth() auth: AuthContext) {
    return this.investigations.portalRadiologyReports(await this.patientId(auth));
  }

  @Get('radiology-reports/:id')
  @SelfAccess('self.records.read')
  async radiologyReport(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.investigations.portalRadiologyReport(await this.patientId(auth), id);
  }

  @Get('radiology-attachments/:id/download')
  @SelfAccess('self.records.read')
  async download(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext, @Res({ passthrough: true }) res: Response) {
    return fileResponse(res, await this.investigations.portalDownload(await this.patientId(auth), auth.userId, id));
  }
}
