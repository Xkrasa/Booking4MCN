import { Module } from '@nestjs/common';
import { AuditModule } from '@server/modules/audit/audit.module';
import { MakeupAttendanceController } from './makeup-attendance.controller';
import { MakeupAttendanceService } from './makeup-attendance.service';

// 审计留痕依赖 AuditService：AuditModule 非全局模块，必须显式导入才能解析注入
// （与其余持有审计依赖的模块同形）。漏配时 Nest 启动期即抛 UnknownDependenciesException。
@Module({
  imports: [AuditModule],
  controllers: [MakeupAttendanceController],
  providers: [MakeupAttendanceService],
  exports: [MakeupAttendanceService],
})
export class MakeupAttendanceModule {}
