import { Module } from '@nestjs/common';
import { AdminScheduleController } from './admin-schedule.controller';
import { AdminScheduleService } from './admin-schedule.service';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';
import { AuditModule } from '@server/modules/audit/audit.module';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { RoomMaintenanceModule } from '@server/modules/room-maintenance/room-maintenance.module';

@Module({
  imports: [
    ExternalStreamerModule,
    AuditModule,
    NotificationModule,
    RoomMaintenanceModule,
  ],
  controllers: [AdminScheduleController],
  providers: [AdminScheduleService],
})
export class AdminScheduleModule {}
