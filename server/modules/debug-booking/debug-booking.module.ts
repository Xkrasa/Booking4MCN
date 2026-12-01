import { Module } from '@nestjs/common';
import { RoomMaintenanceModule } from '@server/modules/room-maintenance/room-maintenance.module';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { AuditModule } from '@server/modules/audit/audit.module';
import { DebugBookingController } from './debug-booking.controller';
import { DebugBookingService } from './debug-booking.service';
import { DebugBanService } from './debug-ban.service';

@Module({
  // 档期暂停（调试师档位）复用维保机制；通知走出箱；创建写审计；
  // 线下凭证只查本库在册直播预约（ADR-0024），无外部模块依赖
  imports: [RoomMaintenanceModule, NotificationModule, AuditModule],
  controllers: [DebugBookingController],
  // 爽约封禁与申诉独立成服务：调试预约服务依赖它（创建查守卫、确认做阶梯判定），反向不依赖
  providers: [DebugBookingService, DebugBanService],
  exports: [DebugBookingService, DebugBanService],
})
export class DebugBookingModule {}
