import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { clinicalAccessQuerySchema, documentListQuerySchema, type ClinicalAccessQuery, type DocumentListQuery } from '@lumio/validation';
import { buildCtx } from '../clinical/context';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodQuery, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { fileResponse } from '../diagnostics/diagnostics.controller';
import { DocumentsService } from './documents.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/**
 * Saved PDF copies at a hospital. The route needs hospital.read (every staff role); the service limits each
 * kind to the staff who may read it (and clinical kinds to a care relationship or break-glass).
 */
@ApiTags('documents')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/documents')
export class DocumentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: DocumentsService,
  ) {}

  @Get()
  @HospitalAccess('hospital.read')
  @ApiZodQuery(documentListQuerySchema)
  @ApiOperation({ summary: "Saved PDF copies of a patient's records, or of one record" })
  async list(@ZodQuery(documentListQuerySchema) q: DocumentListQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.docs.listForStaff(await buildCtx(this.prisma, a, s, r), q, q.breakGlassReason);
  }

  @Get(':id/download')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  @ApiOperation({ summary: 'Download a saved PDF (every download is logged)' })
  async download(@Param('id', uuidPipe) id: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest, @Res({ passthrough: true }) res: Response) {
    return fileResponse(res, await this.docs.openForStaff(await buildCtx(this.prisma, a, s, r), id, clientInfo(r), q.breakGlassReason));
  }
}

/** A patient's own saved PDFs (released records only). */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me/documents')
export class PortalDocumentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: DocumentsService,
  ) {}

  private async patientId(auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patientId;
  }

  @Get()
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My saved documents (prescriptions, reports, bills, receipts, discharge summaries)' })
  async list(@CurrentAuth() a: AuthContext) {
    return this.docs.listForPatient(await this.patientId(a));
  }

  @Get(':id/download')
  @SelfAccess('self.records.read')
  async download(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @ReqCtx() r: AppRequest, @Res({ passthrough: true }) res: Response) {
    return fileResponse(res, await this.docs.openForPatient(await this.patientId(a), a.userId, id, clientInfo(r)));
  }
}
