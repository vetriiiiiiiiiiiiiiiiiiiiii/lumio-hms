import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical/clinical.module';
import { DiagnosticsModule } from '../diagnostics/diagnostics.module';
import { InteropController, PlatformInteropController, PortalInteropController } from './interop.controller';
import { InteropService } from './interop.service';

@Module({
  imports: [ClinicalModule, DiagnosticsModule],
  controllers: [InteropController, PortalInteropController, PlatformInteropController],
  providers: [InteropService],
  exports: [InteropService],
})
export class InteropModule {}
