import { Module } from '@nestjs/common';

import { AuditModule } from '@server/modules/audit/audit.module';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { ResourceAdminService } from './resource-admin.service';
import { ResourceController } from './resource.controller';
import { StaffAdminService } from './staff-admin.service';
import { StaffController } from './staff.controller';
import { StaffRegistryService } from './staff-registry.service';

/**
 * 人员名册模块。
 *
 * - `StaffRegistryService`：快照加载 / 刷新 / 登录自动登记（被 user-profile 复用）
 * - `StaffAdminService` + `StaffController`：管理端的读写（人员与角色），并在停用调试师时
 *   释放其名下未来预约
 * - `ResourceAdminService` + `ResourceController`：排班资源（直播间 / 化妆间）的管理端读写，
 *   直间含可预约范围（绑定数仓运营组）的配置
 * - `AuditModule` / `NotificationModule`：释放通路要用到审计与通知（复用既有实现，
 *   不新造一套「释放」）
 * - `ExternalStreamerModule`：范围配置的组选项数据源（数仓「运营→组」映射缓存视图，
 *   与预约判定共用同一份缓存，配置与判定同源同鲜度）
 */
@Module({
  imports: [AuditModule, NotificationModule, ExternalStreamerModule],
  controllers: [StaffController, ResourceController],
  providers: [StaffRegistryService, StaffAdminService, ResourceAdminService],
  exports: [StaffRegistryService, StaffAdminService, ResourceAdminService],
})
export class StaffModule {}
