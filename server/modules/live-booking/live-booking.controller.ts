import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Query,
  Param,
  Req,
  UseGuards,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { LiveBookingService } from './live-booking.service';
import { FeishuSheetService } from '@server/modules/feishu-sheet/feishu-sheet.service';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { canCreateBooking } from '@server/common/roles';
import { isAdminUserId } from '@server/common/admin-ids';
import { isUuid } from '@server/common/utils/is-uuid';
import {
  CreateLiveBookingDto,
  CreateBatchLiveBookingDto,
  CreateCombinedBookingDto,
  CancelBookingDto,
} from '@server/dto/booking.dto';

@Controller('api')
export class LiveBookingController {
  constructor(
    private readonly liveBookingService: LiveBookingService,
    private readonly feishuSheet: FeishuSheetService,
  ) {}

  /** 飞书同步配置诊断（脱敏，排查用）— 仅管理员登录可查 */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('feishu-sync/diagnostics')
  async getFeishuSyncDiagnostics() {
    return this.feishuSheet.getDiagnostics();
  }

  /**
   * 直播间列表（绑定组的房间按登录人过滤，规则见 LiveBookingService.getLiveRooms）
   *
   * 管理员不过滤：范围是给「运营」设的，管理员要能看到全部房间才能代运营补录
   * （与建单侧的 assertRoomPermission 豁免同源，见 ADR-0023 决策 8）。
   */
  @NeedLogin()
  @Get('live-rooms')
  async getLiveRooms(@Req() req: Request) {
    const userName = req.userContext?.userName ?? '';
    const isAdmin = isAdminUserId(req.userContext?.userId);
    return this.liveBookingService.getLiveRooms(userName, isAdmin);
  }

  /** 查询某日某房间时段状态 */
  @Get('live-bookings')
  @NeedLogin()
  async getLiveBookings(
    @Query('date') date: string,
    @Query('roomId') roomId: string,
  ) {
    return this.liveBookingService.getLiveBookings(date, roomId);
  }

  /** 按日期与时段反查当前账号可约直播间的空闲状态（OPT-05） */
  @Get('live-bookings/room-availability')
  @NeedLogin()
  async getRoomAvailability(
    @Req() req: Request,
    @Query('date') date: string,
    @Query('hours') hoursRaw = '',
  ) {
    const rawParts = hoursRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawParts.length === 0 || rawParts.length > 24) {
      throw new BadRequestException('hours 参数须为 1 到 24 个逗号分隔的小时整数');
    }
    const hours = rawParts.map((part) => {
      if (!/^\d{1,2}$/.test(part)) {
        throw new BadRequestException('hours 参数须为 0–23 的整点整数');
      }
      return Number(part);
    });
    const userName = req.userContext?.userName ?? '';
    const isAdmin = isAdminUserId(req.userContext?.userId);
    return this.liveBookingService.getRoomAvailability(date, hours, userName, isAdmin);
  }

  /** 提交预约（冲突检测 + 评分择优） */
  @NeedLogin()
  @Post('live-bookings')
  async createBooking(@Req() req: Request, @Body() dto: CreateLiveBookingDto) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    // 服务端角色守卫（票 03+22①）：仅运营/管理员可发起，白名单 fail-closed
    if (!canCreateBooking(userId)) {
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }
    return this.liveBookingService.createBooking(dto, userId, userName);
  }

  /** 批量预约（多日期 + 同时段，冲突日期跳过，成功几天算几天） */
  @NeedLogin()
  @Post('live-bookings/batch')
  async createBatchBooking(
    @Req() req: Request,
    @Body() dto: CreateBatchLiveBookingDto,
  ) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    if (!canCreateBooking(userId)) {
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }
    return this.liveBookingService.createBatchBookings(dto, userId, userName);
  }

  /** 直播 + 妆造原子联动预约（单一事务，任一失败整体回滚） */
  @NeedLogin()
  @Post('live-bookings/combined')
  async createCombinedBooking(
    @Req() req: Request,
    @Body() dto: CreateCombinedBookingDto,
  ) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    if (!canCreateBooking(userId)) {
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }
    return this.liveBookingService.createCombinedBooking(dto, userId, userName);
  }

  /** 我的预约列表 */
  @NeedLogin()
  @Get('live-bookings/mine')
  async getMyBookings(
    @Req() req: Request,
    @Query('status') status: string = 'all',
  ) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.liveBookingService.getMyBookings(userId, status, userName);
  }

  /** 取消预约（必填取消原因） */
  @NeedLogin()
  @Patch('live-bookings/:id/cancel')
  async cancelBooking(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: CancelBookingDto,
  ) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.liveBookingService.cancelBooking(id, userId, dto.reason, userName);
  }
}
