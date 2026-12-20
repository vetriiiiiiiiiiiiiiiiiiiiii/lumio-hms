import { Module, type OnModuleInit } from '@nestjs/common';
import { DiagnosticsModule } from '../diagnostics/diagnostics.module';
import { OutboxWorker } from '../notifications/outbox.worker';
import { PatientsModule } from '../patients/patients.module';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { VoiceBridgeGuard } from './voice-bridge.guard';
import { VoiceToolsService } from './voice-tools.service';
import { VoiceBridgeController, VoiceController } from './voice.controller';
import { VoiceService } from './voice.service';

@Module({
  imports: [SchedulingModule, PatientsModule, DiagnosticsModule],
  controllers: [VoiceController, VoiceBridgeController],
  providers: [VoiceService, VoiceToolsService, VoiceBridgeGuard],
})
export class VoiceModule implements OnModuleInit {
  constructor(
    private readonly worker: OutboxWorker,
    private readonly voice: VoiceService,
  ) {}

  onModuleInit() {
    this.worker.register({ name: 'voice-retention', everyMs: 60 * 60_000, run: () => this.voice.retention() });
  }
}
