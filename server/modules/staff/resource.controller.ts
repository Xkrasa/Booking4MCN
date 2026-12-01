import {
  Body,
  Controller,
  Get,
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
  DeleteResourceDto,
  ReorderResourcesDto,
  SetResourceActiveDto,
  SetRoomGroupsDto,
  UpsertResourceDto,
} from '@server/dto/resource.dto';
import { ResourceAdminService } from './resource-admin.service';

/**
 * 排班资源（直播间 / 化妆间）管理端接口。
 *
 * 整组走 `AdminGuard`，与名册一致：资源与人员的维护是同一类管理动作。
 * 与人员的一个差别：这里**没有**「停用会顺带释放什么」的副作用——房间被停用只影响
 * 「还能不能选它」，不影响任何既有预约（占用的释放由各自的预约域负责）。
 */
@Controller('api/admin/resources')
@UseGuards(AdminGuard)
@NeedLogin()
export class ResourceController {
  constructor(private readonly resources: ResourceAdminService) {}

  /** 列表：**含已停用**（否则无法恢复）；每个直播间附带绑定组数组 */
  @Get()
  async list() {
    return this.resources.list();
  }

  /**
   * 可预约范围的组选项：数仓组名去重集合 + 可用性信号。
   * available=false 表示数仓不可用，前端据此禁用配置（不允许凭记忆手选死组）。
   */
  @Get('group-options')
  async groupOptions() {
    return this.resources.getRoomGroupOptions();
  }

  /** 新增或更新（名称、楼层） */
  @Post()
  async upsert(@Req() req: Request, @Body() dto: UpsertResourceDto) {
    return this.resources.upsert(dto, actorOf(req));
  }

  /** 启用 / 停用 */
  @Patch('active')
  async setActive(@Req() req: Request, @Body() dto: SetResourceActiveDto) {
    return this.resources.setActive(dto, actorOf(req));
  }

  /**
   * 硬删房间：仅零引用（无预约、无维保记录）的房间允许（有历史返回 400 并提示
   * 改用停用），直播间的绑定组行随之删除。变更写 resource.update 审计。
   */
  @Post('delete')
  async delete(@Req() req: Request, @Body() dto: DeleteResourceDto) {
    return this.resources.delete(dto, actorOf(req));
  }

  /** 拖拽排序：数组下标即新的顺序 */
  @Put('order')
  async reorder(@Req() req: Request, @Body() dto: ReorderResourcesDto) {
    return this.resources.reorder(dto, actorOf(req));
  }

  /**
   * 可预约范围：整存整取设置直播间绑定的数仓运营组（一次提交完整集合，
   * 服务端差量同步；空数组 = 清空即不限制）。变更写 resource.update 审计。
   */
  @Put('groups')
  async setRoomGroups(@Req() req: Request, @Body() dto: SetRoomGroupsDto) {
    return this.resources.setRoomGroups(dto, actorOf(req));
  }
}

function actorOf(req: Request): { userId: string; userName?: string } {
  return {
    userId: req.userContext?.userId ?? '',
    userName: req.userContext?.userName,
  };
}
