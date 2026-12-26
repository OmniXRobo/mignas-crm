import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthModule } from './auth/auth.module.js';
import { ProblemFilter } from './common/problem.filter.js';
import { ConfigModule } from './config/config.module.js';
import { EmailModule } from './email/email.module.js';
import { ExternalModule } from './external/external.module.js';
import { FlagsModule } from './flags/flags.module.js';
import { LibraryModule } from './library/library.module.js';
import { AppointmentsModule } from './appointments/appointments.module.js';
import { AttendanceModule } from './attendance/attendance.module.js';
import { LeadsModule } from './leads/leads.module.js';
import { LeadAutomationModule } from './lead-automation/lead-automation.module.js';
import { LeadRegisterModule } from './lead-register/lead-register.module.js';
import { HealthController } from './health/health.controller.js';
import { InboxModule } from './inbox/inbox.module.js';
import { LiveModule } from './live/live.module.js';
import { MediaModule } from './media/media.module.js';
import { MailModule } from './mail/mail.module.js';
import { PortalModule } from './portal/portal.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PushModule } from './push/push.module.js';
import { RolesModule } from './roles/roles.module.js';
import { SocialModule } from './social/social.module.js';
import { StoreModule } from './store/store.module.js';
import { UsersModule } from './users/users.module.js';
import { WhatsAppModule } from './whatsapp/whatsapp.module.js';
import { WorkspaceModule } from './workspace/workspace.module.js';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    MailModule,
    AuditModule,
    // In-memory per-instance limits. Moves to Redis storage when the API runs more than one instance (ADR 0007).
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', limit: 300, ttl: 60_000 }],
      // Only for automated tests; refused in production by env validation.
      skipIf: () => process.env.RATE_LIMIT_DISABLED === 'true',
    }),
    AuthModule,
    UsersModule,
    RolesModule,
    FlagsModule,
    LibraryModule,
    LeadsModule,
    LeadAutomationModule,
    LeadRegisterModule,
    AppointmentsModule,
    AttendanceModule,
    PortalModule,
    WhatsAppModule,
    LiveModule,
    MediaModule,
    InboxModule,
    PushModule,
    StoreModule,
    SocialModule,
    WorkspaceModule,
    EmailModule,
    ExternalModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
