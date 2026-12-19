import { Module } from '@nestjs/common';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { DirectoryController } from './directory.controller';

@Module({
  imports: [SchedulingModule],
  controllers: [DirectoryController],
})
export class DirectoryModule {}
