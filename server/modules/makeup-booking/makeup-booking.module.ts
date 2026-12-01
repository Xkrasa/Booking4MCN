import { Module } from '@nestjs/common';
import { MakeupBookingController } from './makeup-booking.controller';
import { MakeupBookingService } from './makeup-booking.service';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';
import { RoomMaintenanceModule } from '@server/modules/room-maintenance/room-maintenance.module';
import { MakeupAttendanceModule } from '@server/modules/makeup-attendance/makeup-attendance.module';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { AuditModule } from '@server/modules/audit/audit.module';

@Module({
  imports: [
    ExternalStreamerModule,
    RoomMaintenanceModule,
    MakeupAttendanceModule,
    NotificationModule,
    AuditModule,
  ],
  controllers: [MakeupBookingController],
  providers: [MakeupBookingService],
})
export class MakeupBookingModule {}
