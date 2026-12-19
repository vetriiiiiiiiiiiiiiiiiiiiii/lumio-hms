import { Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  admissionQuerySchema,
  admissionRequestSchema,
  administrationSchema,
  admitSchema,
  assignNurseSchema,
  bedBoardQuerySchema,
  bedsCreateSchema,
  bedStatusSchema,
  cancelAdmissionSchema,
  dischargeSummarySchema,
  finalizeDischargeSummarySchema,
  marQuerySchema,
  medicationOrderSchema,
  nursingNoteSchema,
  observationSchema,
  stopMedicationSchema,
  transferBedSchema,
  wardSchema,
  wardUpdateSchema,
  type AdmissionQuery,
  type AdmissionRequestInput,
  type AdministrationInput,
  type AdmitInput,
  type AssignNurseInput,
  type BedBoardQuery,
  type BedsCreateInput,
  type BedStatusInput,
  type DischargeSummaryInput,
  type MedicationOrderInput,
  type NursingNoteInput,
  type ObservationInput,
  type TransferBedInput,
  type WardInput,
  type WardUpdateInput,
} from '@lumio/validation';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import type { AppRequest, AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { buildCtx } from '../clinical/context';
import { AdmissionsService } from './admissions.service';
import { NursingService } from './nursing.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const chartQuery = z.object({ breakGlassReason: z.string().trim().min(10).max(300).optional() });

/** Inpatient operations: wards and beds, admissions, nursing chart, medication chart and discharge. */
@ApiTags('ipd')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class IpdController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly admissions: AdmissionsService,
    private readonly nursing: NursingService,
  ) {}

  private ctx(a: AuthContext, s: HospitalScope, r: AppRequest) {
    return buildCtx(this.prisma, a, s, r);
  }

  // ───────────── Wards and beds ─────────────

  @Get('wards')
  @HospitalAccess('hospital.read')
  @ApiOperation({ summary: 'Wards with bed counts by status' })
  async wards(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.wards(await this.ctx(a, s, r));
  }

  @Post('wards')
  @HospitalAccess('bed.manage')
  @ApiZodBody(wardSchema)
  async createWard(@ZodBody(wardSchema) b: WardInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.createWard(await this.ctx(a, s, r), b);
  }

  @Patch('wards/:id')
  @HospitalAccess('bed.manage')
  @ApiZodBody(wardUpdateSchema)
  async updateWard(@Param('id', uuidPipe) id: string, @ZodBody(wardUpdateSchema) b: WardUpdateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.updateWard(await this.ctx(a, s, r), id, b);
  }

  @Post('wards/:id/beds')
  @HospitalAccess('bed.manage')
  @ApiZodBody(bedsCreateSchema)
  async addBeds(@Param('id', uuidPipe) id: string, @ZodBody(bedsCreateSchema) b: BedsCreateInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.addBeds(await this.ctx(a, s, r), id, b);
  }

  @Get('beds')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(bedBoardQuerySchema)
  @ApiOperation({ summary: 'Bed board: every bed, its status and occupant' })
  async beds(@ZodQuery(bedBoardQuerySchema) q: BedBoardQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.bedBoard(await this.ctx(a, s, r), q);
  }

  @Put('beds/:id/status')
  @HospitalAccess('hospital.read')
  @ApiZodBody(bedStatusSchema)
  @ApiOperation({ summary: 'Mark a bed clean, under cleaning or under maintenance' })
  async bedStatus(@Param('id', uuidPipe) id: string, @ZodBody(bedStatusSchema) b: BedStatusInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.setBedStatus(await this.ctx(a, s, r), id, b);
  }

  // ───────────── Admissions ─────────────

  @Get('admissions')
  @HospitalAccess('admission.read')
  @ApiZodQuery(admissionQuerySchema)
  async list(@ZodQuery(admissionQuerySchema) q: AdmissionQuery, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.list(await this.ctx(a, s, r), q);
  }

  @Post('admissions')
  @HospitalAccess('admission.manage')
  @ApiZodBody(admissionRequestSchema)
  @ApiOperation({ summary: 'Request an admission (doctor or admission desk)' })
  async request(@ZodBody(admissionRequestSchema) b: AdmissionRequestInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.request(await this.ctx(a, s, r), b);
  }

  @Get('admissions/:id')
  @HospitalAccess('admission.read')
  async get(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.get(await this.ctx(a, s, r), id);
  }

  @Post('admissions/:id/admit')
  @HospitalAccess('admission.manage')
  @ApiZodBody(admitSchema)
  @ApiOperation({ summary: 'Admit to a free bed; opens the inpatient visit' })
  async admit(@Param('id', uuidPipe) id: string, @ZodBody(admitSchema) b: AdmitInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.admit(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/transfer')
  @HospitalAccess('admission.manage')
  @ApiZodBody(transferBedSchema)
  async transfer(@Param('id', uuidPipe) id: string, @ZodBody(transferBedSchema) b: TransferBedInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.transfer(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/cancel')
  @HospitalAccess('admission.manage')
  @ApiZodBody(cancelAdmissionSchema)
  async cancel(@Param('id', uuidPipe) id: string, @ZodBody(cancelAdmissionSchema) b: { reason: string }, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.cancel(await this.ctx(a, s, r), id, b.reason);
  }

  @Post('admissions/:id/approve-discharge')
  @HospitalAccess('admission.discharge.approve')
  async approveDischarge(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.approveDischarge(await this.ctx(a, s, r), id);
  }

  @Post('admissions/:id/discharge')
  @HospitalAccess('admission.manage')
  @ApiOperation({ summary: 'Discharge: release the bed, end the chart; reports unbilled or unpaid items' })
  async discharge(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.admissions.discharge(await this.ctx(a, s, r), id);
  }

  // ───────────── Nursing ─────────────

  @Get('nurses')
  @HospitalAccess('nursing.assign')
  async nurses(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.nurses(await this.ctx(a, s, r));
  }

  @Post('admissions/:id/nurses')
  @HospitalAccess('nursing.assign')
  @ApiZodBody(assignNurseSchema)
  @ApiOperation({ summary: 'Assign a nurse (default: yourself)' })
  async assign(@Param('id', uuidPipe) id: string, @ZodBody(assignNurseSchema) b: AssignNurseInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.assign(await this.ctx(a, s, r), id, b.nurseStaffId);
  }

  @Delete('admissions/:id/nurses/:assignmentId')
  @HospitalAccess('nursing.assign')
  async unassign(@Param('id', uuidPipe) id: string, @Param('assignmentId', uuidPipe) assignmentId: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.unassign(await this.ctx(a, s, r), id, assignmentId);
  }

  @Get('admissions/:id/chart')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(chartQuery)
  @ApiOperation({ summary: 'Inpatient chart (care relationship or audited emergency access)' })
  async chart(@Param('id', uuidPipe) id: string, @ZodQuery(chartQuery) q: { breakGlassReason?: string }, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.chart(await this.ctx(a, s, r), id, q.breakGlassReason);
  }

  @Post('admissions/:id/observations')
  @HospitalAccess('nursing.observation.write')
  @ApiZodBody(observationSchema)
  async observe(@Param('id', uuidPipe) id: string, @ZodBody(observationSchema) b: ObservationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.observe(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/notes')
  @HospitalAccess('patient.clinical.read')
  @ApiZodBody(nursingNoteSchema)
  @ApiOperation({ summary: 'Nursing note or shift handover (nurses and the attending doctor)' })
  async note(@Param('id', uuidPipe) id: string, @ZodBody(nursingNoteSchema) b: NursingNoteInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.note(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/medication-orders')
  @HospitalAccess('prescription.create')
  @ApiZodBody(medicationOrderSchema)
  async orderMedication(@Param('id', uuidPipe) id: string, @ZodBody(medicationOrderSchema) b: MedicationOrderInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.orderMedication(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/medication-orders/:orderId/stop')
  @HospitalAccess('prescription.create')
  @ApiZodBody(stopMedicationSchema)
  async stopMedication(@Param('id', uuidPipe) id: string, @Param('orderId', uuidPipe) orderId: string, @ZodBody(stopMedicationSchema) b: { reason: string }, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.stopMedication(await this.ctx(a, s, r), id, orderId, b.reason);
  }

  @Get('admissions/:id/mar')
  @HospitalAccess('patient.clinical.read')
  @ApiZodQuery(marQuerySchema)
  @ApiOperation({ summary: 'Medication administration record for one day' })
  async mar(@Param('id', uuidPipe) id: string, @ZodQuery(marQuerySchema) q: { date?: string }, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.mar(await this.ctx(a, s, r), id, q.date);
  }

  @Post('admissions/:id/administrations')
  @HospitalAccess('nursing.medication.administer')
  @ApiZodBody(administrationSchema)
  @ApiOperation({ summary: 'Record a dose as administered, withheld or missed' })
  async administer(@Param('id', uuidPipe) id: string, @ZodBody(administrationSchema) b: AdministrationInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.administer(await this.ctx(a, s, r), id, b);
  }

  // ───────────── Discharge summary ─────────────

  @Put('admissions/:id/discharge-summary')
  @HospitalAccess('admission.discharge.approve')
  @ApiZodBody(dischargeSummarySchema)
  async saveSummary(@Param('id', uuidPipe) id: string, @ZodBody(dischargeSummarySchema) b: DischargeSummaryInput, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.saveSummary(await this.ctx(a, s, r), id, b);
  }

  @Post('admissions/:id/discharge-summary/finalize')
  @HospitalAccess('admission.discharge.approve')
  @ApiZodBody(finalizeDischargeSummarySchema)
  async finalizeSummary(@Param('id', uuidPipe) id: string, @ZodBody(finalizeDischargeSummarySchema) b: { releasedToPatient: boolean }, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.finalizeSummary(await this.ctx(a, s, r), id, b.releasedToPatient);
  }

  @Post('admissions/:id/discharge-summary/release')
  @HospitalAccess('admission.discharge.approve')
  async releaseSummary(@Param('id', uuidPipe) id: string, @CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ReqCtx() r: AppRequest) {
    return this.nursing.releaseSummary(await this.ctx(a, s, r), id);
  }
}

