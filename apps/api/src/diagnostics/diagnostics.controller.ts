import { Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  acknowledgeSchema,
  catalogueQuerySchema,
  clinicalAccessQuerySchema,
  collectSampleSchema,
  correctionSchema,
  investigationCancelSchema,
  labOrderSchema,
  labPackageSchema,
  labPackageUpdateSchema,
  labResultEntrySchema,
  labSendBackSchema,
  labTestSchema,
  labTestUpdateSchema,
  labVerifySchema,
  labWorklistQuerySchema,
  radiologyOrderSchema,
  radiologyPrioritySchema,
  radiologyReportSchema,
  radiologyScheduleSchema,
  radiologyServiceSchema,
  radiologyServiceUpdateSchema,
  radiologyStartSchema,
  radiologyWorklistQuerySchema,
  rejectSampleSchema,
  type AcknowledgeInput,
  type CatalogueQuery,
  type ClinicalAccessQuery,
  type CollectSampleInput,
  type CorrectionInput,
  type InvestigationCancelInput,
  type LabOrderInput,
  type LabPackageInput,
  type LabPackageUpdateInput,
  type LabResultEntryInput,
  type LabSendBackInput,
  type LabTestInput,
  type LabTestUpdateInput,
  type LabVerifyInput,
  type LabWorklistQuery,
  type RadiologyOrderInput,
  type RadiologyPriorityInput,
  type RadiologyReportInput,
  type RadiologyScheduleInput,
  type RadiologyServiceInput,
  type RadiologyServiceUpdateInput,
  type RadiologyStartInput,
  type RadiologyWorklistQuery,
  type RejectSampleInput,
} from '@lumio/validation';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import type { AppRequest, AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { buildCtx } from '../clinical/context';
import { CatalogueService } from './catalogue.service';
import { InvestigationsService } from './investigations.service';
import { LabService } from './lab.service';
import { RadiologyService, type UploadedFile as Upload } from './radiology.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
/** Absolute upload cap; the configured ATTACHMENT_MAX_MB is checked in the service. */
const UPLOAD_CAP_BYTES = 200 * 1024 * 1024;

export function fileResponse(res: Response, f: { stream: NodeJS.ReadableStream; fileName: string; contentType: string; size: number }) {
  res.set({
    'Content-Type': f.contentType,
    'Content-Length': String(f.size),
    'Content-Disposition': `attachment; filename="${f.fileName.replace(/"/g, '')}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return new StreamableFile(f.stream as never);
}

/**
 * Laboratory and radiology. Route permissions are the minimum; services add care-relationship,
 * ordering-doctor, either-of and four-eyes checks (see docs/RBAC_MATRIX.md and WORKFLOW W15–W16).
 */
@ApiTags('diagnostics')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class DiagnosticsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogue: CatalogueService,
    private readonly lab: LabService,
    private readonly radiology: RadiologyService,
    private readonly investigations: InvestigationsService,
  ) {}

  private ctx(auth: AuthContext, scope: HospitalScope, req: AppRequest) {
    return buildCtx(this.prisma, auth, scope, req);
  }

  // ─────────── Catalogues ───────────

  @Get('lab/tests')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(catalogueQuerySchema)
  async tests(@ZodQuery(catalogueQuerySchema) q: CatalogueQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.listTests(await this.ctx(a, s, r), q);
  }

  @Post('lab/tests')
  @HospitalAccess('lab.catalogue.manage')
  @ApiZodBody(labTestSchema)
  async createTest(@ZodBody(labTestSchema) b: LabTestInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.createTest(await this.ctx(a, s, r), b);
  }

  @Patch('lab/tests/:id')
  @HospitalAccess('lab.catalogue.manage')
  @ApiZodBody(labTestUpdateSchema)
  async updateTest(@Param('id', uuidPipe) id: string, @ZodBody(labTestUpdateSchema) b: LabTestUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.updateTest(await this.ctx(a, s, r), id, b);
  }

  @Get('lab/packages')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(catalogueQuerySchema)
  async packages(@ZodQuery(catalogueQuerySchema) q: CatalogueQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.listPackages(await this.ctx(a, s, r), q);
  }

  @Post('lab/packages')
  @HospitalAccess('lab.catalogue.manage')
  @ApiZodBody(labPackageSchema)
  async createPackage(@ZodBody(labPackageSchema) b: LabPackageInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.createPackage(await this.ctx(a, s, r), b);
  }

  @Patch('lab/packages/:id')
  @HospitalAccess('lab.catalogue.manage')
  @ApiZodBody(labPackageUpdateSchema)
  async updatePackage(@Param('id', uuidPipe) id: string, @ZodBody(labPackageUpdateSchema) b: LabPackageUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.updatePackage(await this.ctx(a, s, r), id, b);
  }

  @Get('radiology/services')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(catalogueQuerySchema)
  async services(@ZodQuery(catalogueQuerySchema) q: CatalogueQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.listServices(await this.ctx(a, s, r), q);
  }

  @Post('radiology/services')
  @HospitalAccess('radiology.catalogue.manage')
  @ApiZodBody(radiologyServiceSchema)
  async createService(@ZodBody(radiologyServiceSchema) b: RadiologyServiceInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.createService(await this.ctx(a, s, r), b);
  }

  @Patch('radiology/services/:id')
  @HospitalAccess('radiology.catalogue.manage')
  @ApiZodBody(radiologyServiceUpdateSchema)
  async updateService(@Param('id', uuidPipe) id: string, @ZodBody(radiologyServiceUpdateSchema) b: RadiologyServiceUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.catalogue.updateService(await this.ctx(a, s, r), id, b);
  }

  // ─────────── Clinician ───────────

  @Get('visits/:visitId/investigations')
  @HospitalAccess('consultation.read')
  @ApiOperation({ summary: 'Lab and radiology orders of a visit, with verified results only' })
  @ApiZodQuery(clinicalAccessQuerySchema)
  async visitInvestigations(@Param('visitId', uuidPipe) visitId: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.investigations.forVisit(await this.ctx(a, s, r), visitId, q.breakGlassReason);
  }

  @Get('doctor/results')
  @HospitalAccess('report.review')
  @ApiOperation({ summary: 'Verified results to review for orders the signed-in doctor placed, and open critical alerts' })
  async inbox(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.investigations.doctorInbox(await this.ctx(a, s, r));
  }

  // ─────────── Laboratory ───────────

  @Post('visits/:visitId/lab-orders')
  @HospitalAccess('investigation.order')
  @ApiZodBody(labOrderSchema)
  async orderLab(@Param('visitId', uuidPipe) visitId: string, @ZodBody(labOrderSchema) b: LabOrderInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.createOrder(await this.ctx(a, s, r), visitId, b);
  }

  @Get('lab/worklist')
  @HospitalAccess('lab.order.read')
  @ApiZodQuery(labWorklistQuerySchema)
  async labWorklist(@ZodQuery(labWorklistQuerySchema) q: LabWorklistQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.worklist(await this.ctx(a, s, r), q);
  }

  @Get('lab/critical-alerts')
  @HospitalAccess('lab.order.read')
  async criticalAlerts(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.openAlerts(await this.ctx(a, s, r));
  }

  @Get('lab-orders/:id')
  @HospitalAccess('lab.order.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async labOrder(@Param('id', uuidPipe) id: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.getOrder(await this.ctx(a, s, r), id, q.breakGlassReason);
  }

  @Post('lab-orders/:id/samples')
  @HospitalAccess('lab.sample.manage')
  @ApiZodBody(collectSampleSchema)
  async collect(@Param('id', uuidPipe) id: string, @ZodBody(collectSampleSchema) b: CollectSampleInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.collect(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-samples/:id/receive')
  @HospitalAccess('lab.sample.manage')
  async receive(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.receive(await this.ctx(a, s, r), id);
  }

  @Post('lab-samples/:id/reject')
  @HospitalAccess('lab.sample.manage')
  @ApiZodBody(rejectSampleSchema)
  async rejectSample(@Param('id', uuidPipe) id: string, @ZodBody(rejectSampleSchema) b: RejectSampleInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.rejectSample(await this.ctx(a, s, r), id, b);
  }

  @Put('lab-order-items/:id/results')
  @HospitalAccess('lab.result.enter')
  @ApiZodBody(labResultEntrySchema)
  async results(@Param('id', uuidPipe) id: string, @ZodBody(labResultEntrySchema) b: LabResultEntryInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.enterResults(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-order-items/:id/verify')
  @HospitalAccess('lab.result.verify')
  @ApiZodBody(labVerifySchema)
  async verify(@Param('id', uuidPipe) id: string, @ZodBody(labVerifySchema) b: LabVerifyInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.verify(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-order-items/:id/send-back')
  @HospitalAccess('lab.result.verify')
  @ApiZodBody(labSendBackSchema)
  async sendBack(@Param('id', uuidPipe) id: string, @ZodBody(labSendBackSchema) b: LabSendBackInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.sendBack(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-order-items/:id/correct')
  @HospitalAccess('lab.result.verify')
  @ApiZodBody(correctionSchema)
  async correctLab(@Param('id', uuidPipe) id: string, @ZodBody(correctionSchema) b: CorrectionInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.correct(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-order-items/:id/cancel')
  @HospitalAccess('lab.order.read')
  @ApiOperation({ summary: 'Cancel a test (ordering doctor, or lab staff with lab.sample.manage)' })
  @ApiZodBody(investigationCancelSchema)
  async cancelLab(@Param('id', uuidPipe) id: string, @ZodBody(investigationCancelSchema) b: InvestigationCancelInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.cancelItem(await this.ctx(a, s, r), id, b);
  }

  @Post('lab-orders/:id/release')
  @HospitalAccess('lab.report.release')
  async release(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.release(await this.ctx(a, s, r), id);
  }

  @Post('lab-orders/:id/review')
  @HospitalAccess('report.review')
  async reviewLab(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.review(await this.ctx(a, s, r), id);
  }

  @Post('lab-critical-alerts/:id/acknowledge')
  @HospitalAccess('report.review')
  @ApiZodBody(acknowledgeSchema)
  async acknowledge(@Param('id', uuidPipe) id: string, @ZodBody(acknowledgeSchema) b: AcknowledgeInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.lab.acknowledge(await this.ctx(a, s, r), id, b);
  }

  // ─────────── Radiology ───────────

  @Post('visits/:visitId/radiology-orders')
  @HospitalAccess('investigation.order')
  @ApiZodBody(radiologyOrderSchema)
  async orderRadiology(@Param('visitId', uuidPipe) visitId: string, @ZodBody(radiologyOrderSchema) b: RadiologyOrderInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.createOrders(await this.ctx(a, s, r), visitId, b);
  }

  @Get('radiology/worklist')
  @HospitalAccess('radiology.order.read')
  @ApiZodQuery(radiologyWorklistQuerySchema)
  async radWorklist(@ZodQuery(radiologyWorklistQuerySchema) q: RadiologyWorklistQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.worklist(await this.ctx(a, s, r), q);
  }

  @Get('radiology/staff')
  @HospitalAccess('radiology.schedule.manage')
  @ApiOperation({ summary: 'Technicians and radiologists who can be assigned to examinations' })
  async radStaff(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.staffOptions(await this.ctx(a, s, r));
  }

  @Get('radiology-orders/:id')
  @HospitalAccess('radiology.order.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async radOrder(@Param('id', uuidPipe) id: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.get(await this.ctx(a, s, r), id, q.breakGlassReason);
  }

  @Post('radiology-orders/:id/schedule')
  @HospitalAccess('radiology.schedule.manage')
  @ApiZodBody(radiologyScheduleSchema)
  async schedule(@Param('id', uuidPipe) id: string, @ZodBody(radiologyScheduleSchema) b: RadiologyScheduleInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.schedule(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/priority')
  @HospitalAccess('radiology.order.read')
  @ApiOperation({ summary: 'Change priority with a reason (ordering doctor or radiology scheduling)' })
  @ApiZodBody(radiologyPrioritySchema)
  async priority(@Param('id', uuidPipe) id: string, @ZodBody(radiologyPrioritySchema) b: RadiologyPriorityInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.setPriority(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/start')
  @HospitalAccess('radiology.schedule.manage')
  @ApiZodBody(radiologyStartSchema)
  async start(@Param('id', uuidPipe) id: string, @ZodBody(radiologyStartSchema) b: RadiologyStartInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.start(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/complete')
  @HospitalAccess('radiology.schedule.manage')
  async complete(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.complete(await this.ctx(a, s, r), id);
  }

  @Put('radiology-orders/:id/report')
  @HospitalAccess('radiology.report.write')
  @ApiZodBody(radiologyReportSchema)
  async report(@Param('id', uuidPipe) id: string, @ZodBody(radiologyReportSchema) b: RadiologyReportInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.saveReport(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/verify')
  @HospitalAccess('radiology.report.verify')
  async verifyRad(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.verify(await this.ctx(a, s, r), id);
  }

  @Post('radiology-orders/:id/correct')
  @HospitalAccess('radiology.report.write')
  @ApiZodBody(correctionSchema)
  async correctRad(@Param('id', uuidPipe) id: string, @ZodBody(correctionSchema) b: CorrectionInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.correct(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/cancel')
  @HospitalAccess('radiology.order.read')
  @ApiOperation({ summary: 'Cancel an examination before it starts (ordering doctor or radiology scheduling)' })
  @ApiZodBody(investigationCancelSchema)
  async cancelRad(@Param('id', uuidPipe) id: string, @ZodBody(investigationCancelSchema) b: InvestigationCancelInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.cancel(await this.ctx(a, s, r), id, b);
  }

  @Post('radiology-orders/:id/review')
  @HospitalAccess('report.review')
  async reviewRad(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.review(await this.ctx(a, s, r), id);
  }

  @Post('radiology-orders/:id/attachments')
  @HospitalAccess('radiology.order.read')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_CAP_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Attach a PDF, JPEG, PNG or DICOM file (radiology staff)' })
  async attach(@Param('id', uuidPipe) id: string, @UploadedFile() file: Upload | undefined, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.radiology.attach(await this.ctx(a, s, r), id, file);
  }

  @Get('radiology-attachments/:id/download')
  @HospitalAccess('radiology.order.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async download(
    @Param('id', uuidPipe) id: string,
    @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery,
    @CurrentAuth() a: AuthContext,
    @CurrentHospital() s: HospitalScope,
    @ReqCtx() r: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return fileResponse(res, await this.radiology.download(await this.ctx(a, s, r), id, q.breakGlassReason));
  }
}
