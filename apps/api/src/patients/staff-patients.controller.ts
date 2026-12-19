import { Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  duplicateCheckSchema,
  mergeDecisionSchema,
  mergeRequestSchema,
  patientSearchSchema,
  patientUpdateSchema,
  staffPatientRegistrationSchema,
  type DuplicateCheckInput,
  type MergeDecisionInput,
  type MergeRequestInput,
  type PatientSearchInput,
  type PatientUpdateInput,
  type StaffPatientRegistrationInput,
} from '@lumio/validation';
import { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, ReqCtx } from '../common/auth/decorators';
import { clientInfo, type AppRequest, type AuthContext, type HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { StaffPatientsService } from './staff-patients.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const mergeListQuery = z.object({ status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED']).optional() });

@ApiTags('patients')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class StaffPatientsController {
  constructor(private readonly patients: StaffPatientsService) {}

  @Get('patients')
  @HospitalAccess('patient.search')
  @ApiOperation({ summary: 'Search by Global Patient ID, phone, email or name (contacts masked in results)' })
  @ApiZodQuery(patientSearchSchema)
  search(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodQuery(patientSearchSchema) q: PatientSearchInput, @ReqCtx() req: AppRequest) {
    return this.patients.search(scope, auth, q, clientInfo(req));
  }

  @Post('patients/duplicate-check')
  @HospitalAccess('patient.register')
  @ApiOperation({ summary: 'Possible existing records for a new registration (never merges)' })
  @ApiZodBody(duplicateCheckSchema)
  async duplicates(@Param('hospitalId') _h: string, @ZodBody(duplicateCheckSchema) body: DuplicateCheckInput) {
    return { candidates: await this.patients.findDuplicates(body) };
  }

  @Post('patients')
  @HospitalAccess('patient.register')
  @ApiOperation({ summary: 'Register a patient at the desk or by phone. 409 POSSIBLE_DUPLICATE lists likely matches.' })
  @ApiZodBody(staffPatientRegistrationSchema)
  register(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(staffPatientRegistrationSchema) body: StaffPatientRegistrationInput, @ReqCtx() req: AppRequest) {
    return this.patients.register(scope, auth, body, clientInfo(req));
  }

  @Get('patients/:patientId')
  @HospitalAccess('patient.read')
  @ApiOperation({ summary: 'Patient demographic profile (audited)' })
  profile(@Param('hospitalId') _h: string, @Param('patientId', uuidPipe) patientId: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ReqCtx() req: AppRequest) {
    return this.patients.profile(scope, auth, patientId, clientInfo(req));
  }

  @Patch('patients/:patientId')
  @HospitalAccess('patient.update')
  @ApiOperation({ summary: 'Correct demographics; a reason is required and recorded' })
  @ApiZodBody(patientUpdateSchema)
  update(@Param('hospitalId') _h: string, @Param('patientId', uuidPipe) patientId: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(patientUpdateSchema) body: PatientUpdateInput, @ReqCtx() req: AppRequest) {
    return this.patients.update(scope, auth, patientId, body, clientInfo(req));
  }

  @Get('patient-merges')
  @HospitalAccess('patient.read')
  @ApiZodQuery(mergeListQuery)
  merges(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @ZodQuery(mergeListQuery) q: z.output<typeof mergeListQuery>) {
    return this.patients.listMergeRequests(scope, q.status);
  }

  @Post('patient-merges')
  @HospitalAccess('patient.update')
  @ApiOperation({ summary: 'Ask for two records to be merged. A different user with patient.merge must approve.' })
  @ApiZodBody(mergeRequestSchema)
  requestMerge(@Param('hospitalId') _h: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(mergeRequestSchema) body: MergeRequestInput, @ReqCtx() req: AppRequest) {
    return this.patients.requestMerge(scope, auth, body, clientInfo(req));
  }

  @Post('patient-merges/:requestId/decision')
  @HospitalAccess('patient.merge')
  @ApiZodBody(mergeDecisionSchema)
  decide(@Param('hospitalId') _h: string, @Param('requestId', uuidPipe) requestId: string, @CurrentHospital() scope: HospitalScope, @CurrentAuth() auth: AuthContext, @ZodBody(mergeDecisionSchema) body: MergeDecisionInput, @ReqCtx() req: AppRequest) {
    return this.patients.decideMerge(scope, auth, requestId, body, clientInfo(req));
  }
}
