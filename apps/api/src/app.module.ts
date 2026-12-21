import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DocumentsModule } from './documents/documents.module';
import { InteropModule } from './interop/interop.module';
import { AbdmModule } from './abdm/abdm.module';
import { ClusterModule } from './common/cluster/cluster.module';
import { LumioThrottlerStorage } from './common/cluster/postgres-throttler.storage';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { PermissionsGuard } from './common/auth/permissions.guard';
import { AUTH_THROTTLE } from './common/auth/decorators';
import { ConfigModule } from './common/config/config.module';
import { APP_CONFIG, type AppConfig } from './common/config/env';
import { HttpExceptionFilter } from './common/http/http-exception.filter';
import { MonitoringModule } from './common/monitoring/error-reporter.service';
import { DbScopeMiddleware } from './common/prisma/db-scope.middleware';
import { RequestIdMiddleware } from './common/http/request-id.middleware';
import { PrismaModule } from './common/prisma/prisma.module';
import { DepartmentsModule } from './departments/departments.module';
import { ClinicalModule } from './clinical/clinical.module';
import { DiagnosticsModule } from './diagnostics/diagnostics.module';
import { PharmacyModule } from './pharmacy/pharmacy.module';
import { BillingModule } from './billing/billing.module';
import { IpdModule } from './ipd/ipd.module';
import { DirectoryModule } from './directory/directory.module';
import { HealthModule } from './health/health.module';
import { HospitalsModule } from './hospitals/hospitals.module';
import { NotificationsModule } from './notifications/notifications.module';
import { VoiceModule } from './voice/voice.module';
import { AdminModule } from './admin/admin.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PatientsModule } from './patients/patients.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { StaffModule } from './staff/staff.module';

const reflector = new Reflector();

@Module({
  imports: [
    MonitoringModule,
    ConfigModule,
    PrismaModule,
    ClusterModule,
    ThrottlerModule.forRootAsync({
      imports: [ClusterModule],
      inject: [APP_CONFIG, LumioThrottlerStorage],
      useFactory: (config: AppConfig, storage: LumioThrottlerStorage) => ({
        storage,
        throttlers: [
          { name: 'default', ttl: 60_000, limit: config.THROTTLE_DEFAULT_PER_MINUTE },
          {
            name: 'auth',
            ttl: 60_000,
            limit: config.THROTTLE_AUTH_PER_MINUTE,
            // Applies only to handlers marked @AuthRateLimit().
            skipIf: (ctx) => !reflector.get<boolean>(AUTH_THROTTLE, ctx.getHandler()),
          },
        ],
      }),
    }),
    AuditModule,
    NotificationsModule,
    VoiceModule,
    DocumentsModule,
    InteropModule,
    AbdmModule,
    AdminModule,
    AuthModule,
    HealthModule,
    OrganizationsModule,
    HospitalsModule,
    DepartmentsModule,
    StaffModule,
    PatientsModule,
    SchedulingModule,
    DirectoryModule,
    ClinicalModule,
    DiagnosticsModule,
    PharmacyModule,
    BillingModule,
    IpdModule,
  ],
  providers: [
    // Order matters: rate limit → authenticate → authorize.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware, DbScopeMiddleware).forRoutes('*');
  }
}
