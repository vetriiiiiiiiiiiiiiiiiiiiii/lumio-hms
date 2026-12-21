import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, PlatformAccess, Public } from '../common/auth/decorators';
import { AppException } from '../common/http/app-exception';
import type { AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ZodBody } from '../common/http/zod';
import { AbdmService } from './abdm.service';
import { GatewayError, INBOUND, type InboundKind } from './gateway';

const abhaSchema = z.object({
  abhaAddress: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._]{2,31}@[a-z]{2,10}$/, 'An ABHA address looks like name@abdm or name@sbx').optional(),
  abhaNumber: z.string().trim().regex(/^\d{2}-?\d{4}-?\d{4}-?\d{4}$/, 'An ABHA number has 14 digits').optional(),
}).refine((v) => v.abhaAddress || v.abhaNumber, 'Give an ABHA address or an ABHA number');
const hipSchema = z.object({ hipId: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/).nullable() });

/**
 * Calls from the ABDM gateway. The gateway's bearer token is verified against its published keys
 * before anything is stored; the call is answered 202 at once and the on-* reply follows.
 */
@ApiTags('abdm')
@Controller('abdm')
export class AbdmGatewayController {
  constructor(private readonly abdm: AbdmService) {}

  private async accept(kind: InboundKind, h: Record<string, string | undefined>, body: unknown) {
    if (!this.abdm.connected) throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, 'ABDM_NOT_CONNECTED', 'ABDM is not connected');
    try {
      await this.abdm.verifier.verify(h.authorization);
    } catch (e) {
      throw new AppException(HttpStatus.UNAUTHORIZED, 'ABDM_GATEWAY_UNVERIFIED', e instanceof GatewayError ? e.message : 'Gateway token could not be verified');
    }
    const requestId = h['request-id'];
    if (!requestId || requestId.length > 200) throw new AppException(HttpStatus.BAD_REQUEST, 'ABDM_NO_REQUEST_ID', 'REQUEST-ID header is required');
    const id = await this.abdm.receive(kind, requestId, h['x-hip-id'], body);
    if (id) setImmediate(() => void this.abdm.processNow(id));
  }

  @Post(INBOUND.discover) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  discover(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('discover', h, b); }

  @Post(INBOUND.linkInit) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  linkInit(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('linkInit', h, b); }

  @Post(INBOUND.linkConfirm) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  linkConfirm(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('linkConfirm', h, b); }

  @Post(INBOUND.consentNotify) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  consentNotify(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('consentNotify', h, b); }

  @Post(INBOUND.healthInformationRequest) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  hiRequest(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('healthInformationRequest', h, b); }

  @Post(INBOUND.onGenerateToken) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  onGenerateToken(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('onGenerateToken', h, b); }

  @Post(INBOUND.onAddCareContext) @Public() @HttpCode(202) @ApiExcludeEndpoint()
  onAddCareContext(@Headers() h: Record<string, string>, @Body() b: unknown) { return this.accept('onAddCareContext', h, b); }
}

@ApiTags('abdm')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class AbdmStaffController {
  constructor(private readonly abdm: AbdmService) {}

  @Get('patients/:patientId/abdm')
  @HospitalAccess('patient.read')
  @ApiOperation({ summary: "The patient's ABHA, the visits linked to it here, and the consents this hospital has received" })
  summary(@Param('patientId', ParseUUIDPipe) patientId: string, @CurrentHospital() scope: HospitalScope) {
    return this.abdm.patientSummary(scope.hospitalId, patientId);
  }

  @Put('patients/:patientId/abha')
  @HospitalAccess('patient.update')
  @ApiOperation({ summary: "Record the patient's ABHA address or number (from their ABHA card); verified once a link succeeds" })
  @ApiZodBody(abhaSchema)
  recordAbha(@Param('patientId', ParseUUIDPipe) patientId: string, @ZodBody(abhaSchema) body: z.infer<typeof abhaSchema>, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope) {
    return this.abdm.recordAbha(scope.hospitalId, patientId, body, { userId: auth.userId, organizationId: scope.organizationId });
  }

  @Post('abdm/visits/:visitId/link')
  @HospitalAccess('patient.update')
  @ApiOperation({ summary: "Link a visit's released records to the patient's ABHA (HIP-initiated); finishes when ABDM confirms" })
  link(@Param('visitId', ParseUUIDPipe) visitId: string, @CurrentAuth() auth: AuthContext, @CurrentHospital() scope: HospitalScope) {
    return this.abdm.linkVisit(scope.hospitalId, visitId, { userId: auth.userId, organizationId: scope.organizationId });
  }
}

@ApiTags('abdm')
@ApiBearerAuth()
@Controller('platform')
export class AbdmPlatformController {
  constructor(private readonly abdm: AbdmService) {}

  @Get('abdm')
  @PlatformAccess('platform.system.read')
  @ApiOperation({ summary: 'Whether ABDM is connected, and how many hospitals have a HIP id' })
  status() {
    return this.abdm.status();
  }

  @Put('hospitals/:hospitalId/abdm')
  @PlatformAccess('platform.hospitals.manage')
  @ApiOperation({ summary: "Set (or clear) a hospital's ABDM HIP id, from its ABDM / HFR registration" })
  @ApiZodBody(hipSchema)
  setHip(@Param('hospitalId', ParseUUIDPipe) hospitalId: string, @ZodBody(hipSchema) body: z.infer<typeof hipSchema>, @CurrentAuth() auth: AuthContext) {
    return this.abdm.setHipId(hospitalId, body.hipId, { userId: auth.userId });
  }
}
