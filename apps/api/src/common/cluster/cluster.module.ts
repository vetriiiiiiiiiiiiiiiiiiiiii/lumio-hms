import { Global, Module } from '@nestjs/common';
import { JobLeaseService } from './job-lease.service';
import { LumioThrottlerStorage } from './postgres-throttler.storage';

@Global()
@Module({ providers: [JobLeaseService, LumioThrottlerStorage], exports: [JobLeaseService, LumioThrottlerStorage] })
export class ClusterModule {}
