import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Query,
  Param,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { isUuid } from '@server/common/utils/is-uuid';
import { RoomMaintenanceService } from './room-maintenance.service';
import {
  BatchToggleRoomMaintenanceDto,
  CreateRoomMaintenanceDto,
} from '@server/dto/room-maintenance.dto';

@Controller('api')
export class RoomMaintenanceController {
  constructor(private readonly roomMaintenanceService: RoomMaintenanceService) {}

  /** 维保记录列表（含已结束，管理员） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('admin/room-maintenance')
  async listMaintenance() {
    return this.roomMaintenanceService.listMaintenance();
  }

  /** 创建维保记录（管理员） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('admin/room-maintenance')
  async createMaintenance(@Req() req: Request, @Body() dto: CreateRoomMaintenanceDto) {
    const userName = req.userContext?.userName ?? '';
    return this.roomMaintenanceService.createMaintenance(dto, userName);
  }

  /** 批量关闭或开放指定日时段/档位（管理员） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('admin/room-maintenance/batch-toggle')
  async batchToggle(
    @Req() req: Request,
    @Body() dto: BatchToggleRoomMaintenanceDto,
  ) {
    const userName = req.userContext?.userName ?? '';
    return this.roomMaintenanceService.batchToggle(dto, userName);
  }

  /** 结束维保，房间恢复可约（管理员） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Patch('admin/room-maintenance/:id/finish')
  async finishMaintenance(@Param('id') id: string) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    return this.roomMaintenanceService.finishMaintenance(id);
  }

  /** 删除维保记录（管理员） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Delete('admin/room-maintenance/:id')
  async deleteMaintenance(@Param('id') id: string) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    return this.roomMaintenanceService.deleteMaintenance(id);
  }

  /** 某日生效中的维保块（登录用户，供预约页/日历展示） */
  @NeedLogin()
  @Get('room-maintenance/blocks')
  async getBlocks(@Query('date') date: string) {
    return this.roomMaintenanceService.getBlocksForDate(date);
  }
}
