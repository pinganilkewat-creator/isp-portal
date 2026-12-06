import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BranchesModule } from './branches/branches.module';
import { RolesModule } from './roles/roles.module';
import { FollowupModule } from './followup/followup.module';
import { InsightsModule } from './insights/insights.module';
import { AdminModule } from './admin/admin.module';
import { BrandingModule } from './admin/branding.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { BillingModule } from './billing/billing.module';
import { DevicesModule } from './devices/devices.module';
import { NotificationsModule } from './notifications/notifications.module';
import { MessagingModule } from './notifications/messaging.module';
import { OltModule } from './olt/olt.module';
import { TelegramModule } from './telegram/telegram.module';
import { FiberModule } from './fiber/fiber.module';
import { DiagnoseModule } from './diagnose/diagnose.module';
import { TrafficModule } from './traffic/traffic.module';
import { OutageModule } from './outage/outage.module';
import { SystemHealthModule } from './health/system-health.module';
import { InfraModule } from './infra/infra.module';
import { OperationsModule } from './operations/operations.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { PermissionsGuard } from './auth/guards/permissions.guard';
import { HealthController } from './health/health.controller';
import { NetworkModule } from './network/network.module';
import { PrismaModule } from './prisma/prisma.module';
import { SettingsModule } from './settings/settings.module';
import { StaffAlertsModule } from './alerts/staff-alerts';
import { StaffModule } from './staff/staff.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    ScheduleModule.forRoot(),
    PrismaModule,
    AuditModule,
    AuthModule,
    StaffModule,
    SettingsModule,
    StaffAlertsModule,
    NetworkModule,
    BillingModule,
    BranchesModule,
    RolesModule,
    FollowupModule,
    InsightsModule,
    AdminModule,
    BrandingModule,
    IntegrationsModule,
    DevicesModule,
    NotificationsModule,
    MessagingModule,
    OltModule,
    InfraModule,
    TelegramModule,
    FiberModule,
    DiagnoseModule,
    TrafficModule,
    OutageModule,
    SystemHealthModule,
    OperationsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Order matters: rate limit, then authenticate, then check permissions.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
