import { Module } from '@nestjs/common';
import { LiveBookingController } from './live-booking.controller';
import { LiveBookingService } from './live-booking.service';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { LiveAttendanceModule } from '@server/modules/live-attendance/live-attendance.module';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';
import { RoomMaintenanceModule } from '@server/modules/room-maintenance/room-maintenance.module';
import { StreamerScoreModule } from '@server/modules/streamer-score/streamer-score.module';
import { MakeupAttendanceModule } from '@server/modules/makeup-attendance/makeup-attendance.module';
import { AuditModule } from '@server/modules/audit/audit.module';

@Module({
  imports: [FeishuSheetModule, NotificationModule, LiveAttendanceModule, ExternalStreamerModule, RoomMaintenanceModule, StreamerScoreModule, MakeupAttendanceModule, AuditModule],
  controllers: [LiveBookingController],
  providers: [LiveBookingService],
})
export class LiveBookingModule {}
