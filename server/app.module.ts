import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { Module, ValidationPipe } from '@nestjs/common';
import { PlatformModule } from '@server/platform';

import { GlobalExceptionFilter } from './common/filters/exception.filter';
import { LocalAuthModule } from './modules/auth/local-auth.module';
import { LocalStreamerModule } from './modules/local-streamer/local-streamer.module';
import { StorageModule } from './modules/storage/storage.module';
import { SystemSettingsModule } from './modules/system-settings/system-settings.module';
import { ViewModule } from './modules/view/view.module';
import { LiveBookingModule } from './modules/live-booking/live-booking.module';
import { MakeupBookingModule } from './modules/makeup-booking/makeup-booking.module';
import { StreamerScoreModule } from './modules/streamer-score/streamer-score.module';
import { AdminScheduleModule } from './modules/admin-schedule/admin-schedule.module';
import { ExternalStreamerModule } from './modules/external-streamer/external-streamer.module';
import { LiveAttendanceModule } from './modules/live-attendance/live-attendance.module';
import { MakeupAttendanceModule } from './modules/makeup-attendance/makeup-attendance.module';
import { BookingOpenNotifyModule } from './modules/booking-open-notify/booking-open-notify.module';
import { MakeupFeedbackRemindModule } from './modules/makeup-feedback-remind/makeup-feedback-remind.module';
import { MakeupOpenNotifyModule } from './modules/makeup-open-notify/makeup-open-notify.module';
import { RoomMaintenanceModule } from './modules/room-maintenance/room-maintenance.module';
import { DebugBookingModule } from './modules/debug-booking/debug-booking.module';
import { DebugFeedbackRemindModule } from './modules/debug-feedback-remind/debug-feedback-remind.module';
import { DebugConfirmRemindModule } from './modules/debug-confirm-remind/debug-confirm-remind.module';
import { UserProfileModule } from './modules/user-profile/user-profile.module';
import { StaffModule } from './modules/staff/staff.module';
import { NotificationModule } from './modules/notification/notification.module';
import { AuditModule } from './modules/audit/audit.module';
import { ErrorDigestModule } from './modules/error-digest/error-digest.module';
import { LiveWallModule } from './modules/live-wall/live-wall.module';

@Module({
  imports: [
    // 平台 Module，提供平台能力
    PlatformModule.forRoot(),
    // ====== @route-section: business-modules START ======
    LocalAuthModule,
    StorageModule,
    SystemSettingsModule,
    LocalStreamerModule,
    LiveBookingModule,
    MakeupBookingModule,
    StreamerScoreModule,
    AdminScheduleModule,
    ExternalStreamerModule,
    LiveAttendanceModule,
    MakeupAttendanceModule,
    BookingOpenNotifyModule,
    MakeupFeedbackRemindModule,
    MakeupOpenNotifyModule,
    RoomMaintenanceModule,
    DebugBookingModule,
    DebugFeedbackRemindModule,
    DebugConfirmRemindModule,
    UserProfileModule,
    StaffModule,
    NotificationModule,
    AuditModule,
    ErrorDigestModule,
    LiveWallModule,
    // ====== @route-section: business-modules END ======

    // ⚠️ @route-order: last
    // ViewModule is the fallback route module, must be registered last.
    ViewModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
    {
      // 全局入参校验：白名单过滤 + 类型转换
      // 覆盖平台默认 ValidationPipe（其未开启 whitelist），
      // 未知字段将被剥离而非穿透到业务层
      provide: APP_PIPE,
      useFactory: () =>
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: false,
          forbidUnknownValues: true,
          transformOptions: { enableImplicitConversion: true },
        }),
    },
  ],
})
export class AppModule {}
