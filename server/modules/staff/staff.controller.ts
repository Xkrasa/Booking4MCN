import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';

import { AdminGuard } from '@server/common/guards/admin.guard';
import {
  SetStaffRoleDto,
  SetStaffStatusDto,
  UpdateStaffDto,
} from '@server/dto/staff.dto';
import { StaffAdminService } from './staff-admin.service';

/**
 * 人员名册管理端接口。
 *
 * 整组走 `AdminGuard`：**只有管理员**能改人员与角色。
 * 这也意味着 `admin` 本身必须留在部署配置的白名单里（不可页面化）——否则会出现
 * 「谁能改权限」没有根的问题，以及最后一个管理员被误删后无法恢复（见
 * `docs/adr/0008-roster-is-data-admin-stays-hardcoded.md`）。
 */
@Controller('api/admin/staff')
@UseGuards(AdminGuard)
@NeedLogin()
export class StaffController {
  constructor(private readonly staffAdmin: StaffAdminService) {}

  /** 人员列表（含已停用的人与角色；待分配的排在前面） */
  @Get()
  async list() {
    return this.staffAdmin.listStaff();
  }

  /** 停用 / 恢复一个人。停用调试师时会顺带释放其名下未来预约，响应里给出条数 */
  @Patch(':id/status')
  async setStatus(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: SetStaffStatusDto,
  ) {
    return this.staffAdmin.setStaffStatus(id, dto, actorOf(req));
  }

  /**
   * 授予 / 停用某个角色。
   *
   * 注意「停用角色」与「停用人员」是两种操作，但**两者都会释放未来调试预约**：
   * 只要 `debug_technician` 从生效变为不生效，档期就不再生成，孤儿预约必须一起清掉。
   */
  @Put(':id/roles')
  async setRole(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: SetStaffRoleDto,
  ) {
    return this.staffAdmin.setStaffRole(id, dto, actorOf(req));
  }

  /** 更新资料（当前只有 open_id） */
  @Patch(':id')
  async update(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: UpdateStaffDto,
  ) {
    return this.staffAdmin.updateStaff(id, dto, actorOf(req));
  }

  /** 确认已处理：把这个人从「待分配」移出（用于「保留默认角色」这种不改数据的决定） */
  @Post(':id/review')
  async review(@Req() req: Request, @Param('id') id: string) {
    return this.staffAdmin.markReviewed(id, actorOf(req));
  }
}

function actorOf(req: Request): { userId: string; userName?: string } {
  return {
    userId: req.userContext?.userId ?? '',
    userName: req.userContext?.userName,
  };
}
