import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  voiceAnalyticsSchema,
  voiceCallEndSchema,
  voiceCallListSchema,
  voiceCallStartSchema,
  voiceConfigSchema,
  voiceConsentSchema,
  voiceFaqSchema,
  voiceFaqUpdateSchema,
  voiceScreenSchema,
  voiceToolNames,
  voiceToolSchemas,
  voiceTransferSchema,
  voiceTranscriptSchema,
} from '@lumio/validation';
import { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, Public } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { VoiceBridgeGuard } from './voice-bridge.guard';
import { VoiceToolsService } from './voice-tools.service';
import { VoiceService } from './voice.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const AUDIO = new Set(['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/ogg', 'audio/webm']);

/** Hospital administration of the AI receptionist. */
@ApiTags('voice agent')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/voice')
export class VoiceController {
  constructor(private readonly voice: VoiceService) {}

  @Get('config')
  @HospitalAccess('voice_agent.manage')
  @ApiOperation({ summary: 'AI receptionist settings and whether telephony is connected' })
  async config(@CurrentHospital() s: HospitalScope) {
    return this.voice.getConfig(s.hospitalId);
  }

  @Put('config')
  @HospitalAccess('voice_agent.manage')
  @ApiZodBody(voiceConfigSchema)
  @ApiOperation({ summary: 'Change settings (turning on needs a transfer number)' })
  async setConfig(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ZodBody(voiceConfigSchema) body: z.output<typeof voiceConfigSchema>) {
    return this.voice.updateConfig(s.hospitalId, a.userId, body);
  }

  @Get('faqs')
  @HospitalAccess('voice_agent.manage')
  @ApiOperation({ summary: 'Answers the AI may give (hours, parking, visiting times…)' })
  async faqs(@CurrentHospital() s: HospitalScope) {
    return this.voice.faqs(s.hospitalId);
  }

  @Post('faqs')
  @HospitalAccess('voice_agent.manage')
  @ApiZodBody(voiceFaqSchema)
  async addFaq(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ZodBody(voiceFaqSchema) body: z.output<typeof voiceFaqSchema>) {
    return this.voice.addFaq(s.hospitalId, a.userId, body);
  }

  @Patch('faqs/:id')
  @HospitalAccess('voice_agent.manage')
  @ApiZodBody(voiceFaqUpdateSchema)
  async updateFaq(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @Param('id', uuidPipe) id: string, @ZodBody(voiceFaqUpdateSchema) body: z.output<typeof voiceFaqUpdateSchema>) {
    return this.voice.updateFaq(s.hospitalId, a.userId, id, body);
  }

  @Get('calls')
  @HospitalAccess('voice_agent.calls.read')
  @ApiZodQuery(voiceCallListSchema)
  @ApiOperation({ summary: 'Call history (caller number masked)' })
  async calls(@CurrentHospital() s: HospitalScope, @ZodQuery(voiceCallListSchema) q: z.output<typeof voiceCallListSchema>) {
    return this.voice.calls(s.hospitalId, q);
  }

  @Get('calls/:id')
  @HospitalAccess('voice_agent.calls.read')
  @ApiOperation({ summary: 'One call: events, tool calls, transfers, consent, and the transcript when kept' })
  async call(@CurrentHospital() s: HospitalScope, @Param('id', uuidPipe) id: string) {
    return this.voice.call(s.hospitalId, id);
  }

  @Get('analytics')
  @HospitalAccess('voice_agent.calls.read')
  @ApiZodQuery(voiceAnalyticsSchema)
  @ApiOperation({ summary: 'Volume, booking conversion, transfer and failure rates, duration and cost' })
  async analytics(@CurrentHospital() s: HospitalScope, @ZodQuery(voiceAnalyticsSchema) q: z.output<typeof voiceAnalyticsSchema>) {
    return this.voice.analytics(s.hospitalId, q);
  }
}

/**
 * The voice bridge's interface. The bridge runs telephony, speech recognition, speech synthesis and the
 * language model; the HMS only answers through these validated, logged routes. Not reachable without
 * VOICE_BRIDGE_TOKEN.
 */
@ApiTags('voice bridge')
@ApiBearerAuth()
@Public()
@UseGuards(VoiceBridgeGuard)
@Controller('voice/bridge')
export class VoiceBridgeController {
  constructor(
    private readonly voice: VoiceService,
    private readonly tools: VoiceToolsService,
  ) {}

  @Get('tools')
  @ApiOperation({ summary: 'The tools the model may call, as JSON Schema' })
  async toolList() {
    return voiceToolNames.map((name) => ({ name, parameters: z.toJSONSchema(voiceToolSchemas[name], { io: 'input', unrepresentable: 'any' }) }));
  }

  @Post('calls')
  @ApiZodBody(voiceCallStartSchema)
  @ApiOperation({ summary: 'A call was answered: returns the greeting, policy and tool names (idempotent per provider call id)' })
  async start(@ZodBody(voiceCallStartSchema) body: z.output<typeof voiceCallStartSchema>) {
    return this.voice.startCall(body, voiceToolNames);
  }

  @Post('calls/:id/screen')
  @ApiZodBody(voiceScreenSchema)
  @ApiOperation({ summary: 'Emergency screen for one caller utterance (call before the model sees it)' })
  async screen(@Param('id', uuidPipe) id: string, @ZodBody(voiceScreenSchema) body: z.output<typeof voiceScreenSchema>) {
    return this.voice.screen(id, body.text);
  }

  @Post('calls/:id/tools/:tool')
  @ApiOperation({ summary: 'Run one tool for the call' })
  async tool(@Param('id', uuidPipe) id: string, @Param('tool') tool: string, @Body() body: unknown) {
    return this.tools.execute(id, tool, body);
  }

  @Post('calls/:id/transfer')
  @ApiZodBody(voiceTransferSchema)
  async transfer(@Param('id', uuidPipe) id: string, @ZodBody(voiceTransferSchema) body: z.output<typeof voiceTransferSchema>) {
    return this.voice.transfer(id, body);
  }

  @Post('calls/:id/consent')
  @ApiZodBody(voiceConsentSchema)
  async consent(@Param('id', uuidPipe) id: string, @ZodBody(voiceConsentSchema) body: z.output<typeof voiceConsentSchema>) {
    return this.voice.consent(id, body.type, body.granted);
  }

  @Post('calls/:id/transcript')
  @ApiZodBody(voiceTranscriptSchema)
  async transcript(@Param('id', uuidPipe) id: string, @ZodBody(voiceTranscriptSchema) body: z.output<typeof voiceTranscriptSchema>) {
    return this.voice.transcript(id, body);
  }

  @Post('calls/:id/recording')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, durationSeconds: { type: 'integer' } } } })
  async recording(@Param('id', uuidPipe) id: string, @UploadedFile() file: { buffer: Buffer; mimetype: string } | undefined, @Body() body: { durationSeconds?: string }) {
    if (!file || !AUDIO.has(file.mimetype)) throw Errors.badRequest('Upload one audio file (wav, mp3, ogg or webm)', 'VALIDATION_FAILED');
    const d = body?.durationSeconds ? Number(body.durationSeconds) : undefined;
    return this.voice.recording(id, { data: file.buffer, durationSeconds: d !== undefined && Number.isInteger(d) && d >= 0 ? d : undefined });
  }

  @Post('calls/:id/end')
  @ApiZodBody(voiceCallEndSchema)
  async end(@Param('id', uuidPipe) id: string, @ZodBody(voiceCallEndSchema) body: z.output<typeof voiceCallEndSchema>) {
    return this.voice.endCall(id, body);
  }
}
