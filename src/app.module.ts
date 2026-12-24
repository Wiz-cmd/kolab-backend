import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { CommonModule } from './common/common.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { PostsModule } from './posts/posts.module';
import { HotspotsModule } from './hotspots/hotspots.module';
import { ChallengesModule } from './challenges/challenges.module';
import { DealsModule } from './deals/deals.module';
import { ChatModule } from './chat/chat.module';
import { UploadsModule } from './uploads/uploads.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PaymentsModule } from './payments/payments.module';
import { AdminModule } from './admin/admin.module';
import { ReportsModule } from './reports/reports.module';
import { MailModule } from './mail/mail.module';
import { WithdrawalsModule } from './withdrawals/withdrawals.module';
import { ContractsModule } from './contracts/contracts.module';
import { JobsModule } from './jobs/jobs.module';
import { PayoutsModule } from './payouts/payouts.module';
import { VerificationModule } from './verification/verification.module';
import { AlertsModule } from './alerts/alerts.module';
import { PricingModule } from './pricing/pricing.module';
import { CollectionsModule } from './collections/collections.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { ModerationModule } from './moderation/moderation.module';
import { SocialModule } from './social/social.module';
import { AiModule } from './ai/ai.module';
import { TermsModule } from './terms/terms.module';
import { TermsGuard } from './common/terms.guard';
import { AuditModule } from './audit/audit.module';
import { CaptchaModule } from './captcha/captcha.module';
import { RedisService } from './common/redis.service';
import { RequestContextMiddleware } from './common/request-context.middleware';
import { SecurityHeadersMiddleware } from './common/security-headers.middleware';
import { RateLimitMiddleware } from './common/rate-limit.middleware';
import { ApiVersionMiddleware } from './common/api-version.middleware';
import { InputSanitizationMiddleware } from './common/input-sanitization.middleware';
import { WebhookSecurityService } from './common/webhook-security.service';
import { DataExportController } from './users/data-export.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Stage-aware config: loads .env, then .env.<NODE_ENV> overrides on top.
      envFilePath: ['.env', `.env.${process.env.NODE_ENV || 'development'}`, '.env.local'],
    }),
    CommonModule,
    PrismaModule,
    AuthModule,
    UsersModule,
    PostsModule,
    HotspotsModule,
    ChallengesModule,
    DealsModule,
    ChatModule,
    UploadsModule,
    NotificationsModule,
    PaymentsModule,
    AdminModule,
    ReportsModule,
    MailModule,
    WithdrawalsModule,
    ContractsModule,
    JobsModule,
    PayoutsModule,
    VerificationModule,
    AlertsModule,
    PricingModule,
    CollectionsModule,
    AnalyticsModule,
    ModerationModule,
    SocialModule,
    AiModule,
    TermsModule,
    AuditModule,
    CaptchaModule,
  ],
  providers: [AppService, RedisService],
  controllers: [AppController, DataExportController],
  providers: [AppService, WebhookSecurityService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(
        RequestContextMiddleware,
        SecurityHeadersMiddleware,
        ApiVersionMiddleware,
        InputSanitizationMiddleware,
        RateLimitMiddleware,
      )
      .forRoutes('*');
  }
}
