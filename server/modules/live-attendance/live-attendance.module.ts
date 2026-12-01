import { Module } from '@nestjs/common';
import { LiveAttendanceController } from './live-attendance.controller';
import { LiveAttendanceService } from './live-attendance.service';
import { LiveAttendanceAutomationService } from './live-attendance.automation';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';
import { StreamerScoreModule } from '@server/modules/streamer-score/streamer-score.module';
import { AuditModule } from '@server/modules/audit/audit.module';

// 审计留痕依赖 AuditService：AuditModule 非全局模块，必须显式导入才能解析注入
// （与 makeup-attendance 等持有审计依赖的模块同形）。漏配时 Nest 启动期即抛 UnknownDependenciesException。
@Module({
  imports: [ExternalStreamerModule, StreamerScoreModule, AuditModule],
  controllers: [LiveAttendanceController],
  providers: [LiveAttendanceService, LiveAttendanceAutomationService],
  exports: [LiveAttendanceService],
})
export class LiveAttendanceModule {}
