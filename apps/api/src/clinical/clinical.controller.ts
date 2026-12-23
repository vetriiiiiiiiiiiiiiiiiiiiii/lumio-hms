import { Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  allergySchema,
  healthAnswersSchema,
  type HealthAnswers,
  clinicalAccessQuerySchema,
  clinicalNoteSchema,
  consultationAmendSchema,
  consultationDraftSchema,
  diagnosisSchema,
  diagnosisUpdateSchema,
  enteredInErrorSchema,
  finalizeConsultationSchema,
  followUpBookSchema,
  followUpSchema,
  medicalHistorySchema,
  prescriptionCancelSchema,
  prescriptionDraftSchema,
  prescriptionFinalizeSchema,
  recordStatusSchema,
  referralResponseSchema,
  referralSchema,
  timelineQuerySchema,
  vitalSchema,
  type AllergyInput,
  type ClinicalAccessQuery,
  type ClinicalNoteInput,
  type ConsultationAmendInput,
  type ConsultationDraftInput,
  type DiagnosisInput,
  type DiagnosisUpdateInput,
  type EnteredInErrorInput,
  type FinalizeConsultationInput,
  type FollowUpBookInput,
  type FollowUpInput,
  type MedicalHistoryInput,
  type PrescriptionCancelInput,
  type PrescriptionDraftInput,
  type PrescriptionFinalizeInput,
  type RecordStatusInput,
  type ReferralInput,
  type ReferralResponseInput,
  type TimelineQuery,
  type VitalInput,
} from '@lumio/validation';
import { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import type { AppRequest, AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { localDate } from '../scheduling/time';
import { CarePlanService } from './care-plan.service';
import { buildCtx } from './context';
import { ConsultationsService } from './consultations.service';
import { PrescriptionsService } from './prescriptions.service';
import { RecordsService } from './records.service';
import { TimelineService } from './timeline.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const allergyListQuery = clinicalAccessQuerySchema.extend({ includeInactive: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });
const followUpListQuery = z.object({ status: z.enum(['PLANNED', 'BOOKED', 'COMPLETED', 'CANCELLED']).default('PLANNED') });

/**
 * OPD clinical records. Route-level permissions are the minimum; services add the care relationship,
 * treating-doctor and either-of checks (see docs/RBAC_MATRIX.md).
 */
@ApiTags('clinical')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class ClinicalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consultations: ConsultationsService,
    private readonly records: RecordsService,
    private readonly prescriptions: PrescriptionsService,
    private readonly carePlan: CarePlanService,
    private readonly timeline: TimelineService,
  ) {}

  private ctx(auth: AuthContext, scope: HospitalScope, req: AppRequest) {
    return buildCtx(this.prisma, auth, scope, req);
  }

  // ─────────── Doctor worklist and consultation ───────────

  @Get('doctor/worklist')
  @HospitalAccess('consultation.read')
  @ApiOperation({ summary: "The signed-in doctor's patients today, open referrals and draft count" })
  async worklist(@CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    const ctx = await this.ctx(auth, scope, req);
    const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId }, select: { timezone: true } });
    return this.consultations.worklist(ctx, new Date(`${localDate(new Date(), h.timezone)}T00:00:00Z`));
  }

  @Get('visits/:visitId/consultation-workspace')
  @HospitalAccess('consultation.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async workspace(@Param('visitId', uuidPipe) visitId: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.workspace(await this.ctx(auth, scope, req), visitId, q.breakGlassReason);
  }

  @Post('visits/:visitId/consultation')
  @HospitalAccess('consultation.write')
  @ApiOperation({ summary: 'Start (or return) the consultation for this visit; moves the appointment into consultation' })
  async start(@Param('visitId', uuidPipe) visitId: string, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.start(await this.ctx(auth, scope, req), visitId);
  }

  @Patch('consultations/:id')
  @HospitalAccess('consultation.write')
  @ApiZodBody(consultationDraftSchema)
  async saveDraft(@Param('id', uuidPipe) id: string, @ZodBody(consultationDraftSchema) body: ConsultationDraftInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.saveDraft(await this.ctx(auth, scope, req), id, body);
  }

  @Post('consultations/:id/finalize')
  @HospitalAccess('consultation.write')
  @ApiZodBody(finalizeConsultationSchema)
  async finalize(@Param('id', uuidPipe) id: string, @ZodBody(finalizeConsultationSchema) body: FinalizeConsultationInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.finalize(await this.ctx(auth, scope, req), id, body);
  }

  @Post('consultations/:id/amend')
  @HospitalAccess('consultation.write')
  @ApiZodBody(consultationAmendSchema)
  async amend(@Param('id', uuidPipe) id: string, @ZodBody(consultationAmendSchema) body: ConsultationAmendInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.amend(await this.ctx(auth, scope, req), id, body);
  }

  @Get('consultations/:id/versions')
  @HospitalAccess('consultation.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async versions(@Param('id', uuidPipe) id: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.versions(await this.ctx(auth, scope, req), id, q.breakGlassReason);
  }

  @Post('consultations/:id/diagnoses')
  @HospitalAccess('consultation.write')
  @ApiZodBody(diagnosisSchema)
  async addDiagnosis(@Param('id', uuidPipe) id: string, @ZodBody(diagnosisSchema) body: DiagnosisInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.addDiagnosis(await this.ctx(auth, scope, req), id, body);
  }

  @Patch('diagnoses/:id')
  @HospitalAccess('consultation.write')
  @ApiZodBody(diagnosisUpdateSchema)
  async updateDiagnosis(@Param('id', uuidPipe) id: string, @ZodBody(diagnosisUpdateSchema) body: DiagnosisUpdateInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.updateDiagnosis(await this.ctx(auth, scope, req), id, body);
  }

  @Post('visits/:visitId/notes')
  @HospitalAccess('consultation.read')
  @ApiOperation({ summary: 'Append a clinical note or addendum (doctors: consultation.write; nurses: nursing.observation.write)' })
  @ApiZodBody(clinicalNoteSchema)
  async addNote(@Param('visitId', uuidPipe) visitId: string, @ZodBody(clinicalNoteSchema) body: ClinicalNoteInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.consultations.addNote(await this.ctx(auth, scope, req), visitId, body);
  }

  // ─────────── Patient-level records ───────────

  @Post('patients/:patientId/vitals')
  @HospitalAccess('patient.read')
  @ApiOperation({ summary: 'Record vitals (consultation.write or nursing.observation.write)' })
  @ApiZodBody(vitalSchema)
  async recordVital(@Param('patientId', uuidPipe) patientId: string, @ZodBody(vitalSchema) body: VitalInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.recordVital(await this.ctx(auth, scope, req), patientId, body);
  }

  @Get('patients/:patientId/vitals')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async listVitals(@Param('patientId', uuidPipe) patientId: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.listVitals(await this.ctx(auth, scope, req), patientId, q.breakGlassReason);
  }

  @Post('vitals/:id/entered-in-error')
  @HospitalAccess('patient.read')
  @ApiZodBody(enteredInErrorSchema)
  async vitalInError(@Param('id', uuidPipe) id: string, @ZodBody(enteredInErrorSchema) body: EnteredInErrorInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.markVitalInError(await this.ctx(auth, scope, req), id, body);
  }

  @Get('patients/:patientId/allergies')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(allergyListQuery)
  async listAllergies(@Param('patientId', uuidPipe) patientId: string, @ZodQuery(allergyListQuery) q: z.output<typeof allergyListQuery>, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.listAllergies(await this.ctx(auth, scope, req), patientId, q.includeInactive, q.breakGlassReason);
  }

  @Post('patients/:patientId/allergies')
  @HospitalAccess('patient.read')
  @ApiZodBody(allergySchema)
  async addAllergy(@Param('patientId', uuidPipe) patientId: string, @ZodBody(allergySchema) body: AllergyInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.addAllergy(await this.ctx(auth, scope, req), patientId, body);
  }

  @Get('patients/:patientId/health-profile')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async healthProfile(@Param('patientId', uuidPipe) patientId: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.healthProfile(await this.ctx(auth, scope, req), patientId, q.breakGlassReason);
  }

  @Put('patients/:patientId/health-profile')
  @HospitalAccess('patient.read')
  @ApiZodBody(healthAnswersSchema)
  async updateHealthProfile(@Param('patientId', uuidPipe) patientId: string, @ZodBody(healthAnswersSchema) body: HealthAnswers, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.updateHealthProfile(await this.ctx(auth, scope, req), patientId, body);
  }

  @Post('allergies/:id/status')
  @HospitalAccess('patient.read')
  @ApiZodBody(recordStatusSchema)
  async allergyStatus(@Param('id', uuidPipe) id: string, @ZodBody(recordStatusSchema) body: RecordStatusInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.setAllergyStatus(await this.ctx(auth, scope, req), id, body);
  }

  @Get('patients/:patientId/medical-history')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async listHistory(@Param('patientId', uuidPipe) patientId: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.listHistory(await this.ctx(auth, scope, req), patientId, q.breakGlassReason);
  }

  @Post('patients/:patientId/medical-history')
  @HospitalAccess('patient.read')
  @ApiZodBody(medicalHistorySchema)
  async addHistory(@Param('patientId', uuidPipe) patientId: string, @ZodBody(medicalHistorySchema) body: MedicalHistoryInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.addHistory(await this.ctx(auth, scope, req), patientId, body);
  }

  @Post('medical-history/:id/status')
  @HospitalAccess('patient.read')
  @ApiZodBody(recordStatusSchema)
  async historyStatus(@Param('id', uuidPipe) id: string, @ZodBody(recordStatusSchema) body: RecordStatusInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.records.setHistoryStatus(await this.ctx(auth, scope, req), id, body);
  }

  @Get('patients/:patientId/timeline')
  @HospitalAccess('patient.clinical.read')
  @ApiOperation({ summary: 'Chronological patient journey from persisted records (filterable, hospital-aware)' })
  @ApiZodQuery(timelineQuerySchema)
  async timelineFor(@Param('patientId', uuidPipe) patientId: string, @ZodQuery(timelineQuerySchema) q: TimelineQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.timeline.forStaff(await this.ctx(auth, scope, req), patientId, q);
  }

  // ─────────── Prescriptions ───────────

  @Post('consultations/:id/prescriptions')
  @HospitalAccess('prescription.create')
  @ApiZodBody(prescriptionDraftSchema)
  async createPrescription(@Param('id', uuidPipe) id: string, @ZodBody(prescriptionDraftSchema) body: PrescriptionDraftInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.createDraft(await this.ctx(auth, scope, req), id, body);
  }

  @Put('prescriptions/:id')
  @HospitalAccess('prescription.create')
  @ApiZodBody(prescriptionDraftSchema)
  async updatePrescription(@Param('id', uuidPipe) id: string, @ZodBody(prescriptionDraftSchema) body: PrescriptionDraftInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.updateDraft(await this.ctx(auth, scope, req), id, body);
  }

  @Delete('prescriptions/:id')
  @HospitalAccess('prescription.create')
  async discardPrescription(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.discardDraft(await this.ctx(auth, scope, req), id);
  }

  @Post('prescriptions/:id/finalize')
  @HospitalAccess('prescription.finalize')
  @ApiZodBody(prescriptionFinalizeSchema)
  async finalizePrescription(@Param('id', uuidPipe) id: string, @ZodBody(prescriptionFinalizeSchema) body: PrescriptionFinalizeInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.finalize(await this.ctx(auth, scope, req), id, body);
  }

  @Post('prescriptions/:id/revise')
  @HospitalAccess('prescription.create')
  async revisePrescription(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.revise(await this.ctx(auth, scope, req), id);
  }

  @Post('prescriptions/:id/cancel')
  @HospitalAccess('prescription.finalize')
  @ApiZodBody(prescriptionCancelSchema)
  async cancelPrescription(@Param('id', uuidPipe) id: string, @ZodBody(prescriptionCancelSchema) body: PrescriptionCancelInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.cancel(await this.ctx(auth, scope, req), id, body);
  }

  @Get('prescriptions/:id/print')
  @HospitalAccess('consultation.read')
  @ApiZodQuery(clinicalAccessQuerySchema)
  async printPrescription(@Param('id', uuidPipe) id: string, @ZodQuery(clinicalAccessQuerySchema) q: ClinicalAccessQuery, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.prescriptions.printView(await this.ctx(auth, scope, req), id, q.breakGlassReason);
  }

  // ─────────── Follow-ups and referrals ───────────

  @Post('visits/:visitId/follow-up')
  @HospitalAccess('consultation.write')
  @ApiZodBody(followUpSchema)
  async createFollowUp(@Param('visitId', uuidPipe) visitId: string, @ZodBody(followUpSchema) body: FollowUpInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.createFollowUp(await this.ctx(auth, scope, req), visitId, body);
  }

  @Get('follow-ups')
  @HospitalAccess('appointment.read')
  @ApiZodQuery(followUpListQuery)
  async listFollowUps(@ZodQuery(followUpListQuery) q: z.output<typeof followUpListQuery>, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.listFollowUps(await this.ctx(auth, scope, req), q.status);
  }

  @Post('follow-ups/:id/book')
  @HospitalAccess('appointment.read')
  @ApiZodBody(followUpBookSchema)
  async bookFollowUp(@Param('id', uuidPipe) id: string, @ZodBody(followUpBookSchema) body: FollowUpBookInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.bookFollowUp(await this.ctx(auth, scope, req), id, body);
  }

  @Post('follow-ups/:id/cancel')
  @HospitalAccess('appointment.read')
  async cancelFollowUp(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.cancelFollowUp(await this.ctx(auth, scope, req), id);
  }

  @Post('visits/:visitId/referrals')
  @HospitalAccess('consultation.write')
  @ApiZodBody(referralSchema)
  async createReferral(@Param('visitId', uuidPipe) visitId: string, @ZodBody(referralSchema) body: ReferralInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.createReferral(await this.ctx(auth, scope, req), visitId, body);
  }

  @Post('referrals/:id/respond')
  @HospitalAccess('consultation.read')
  @ApiZodBody(referralResponseSchema)
  async respondReferral(@Param('id', uuidPipe) id: string, @ZodBody(referralResponseSchema) body: ReferralResponseInput, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope, @ReqCtx() req: AppRequest) {
    return this.carePlan.respondReferral(await this.ctx(auth, scope, req), id, body);
  }
}
