import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import dayjs from 'dayjs';
import { NeedLogin } from '@server/platform';
import { AdminScheduleService } from './admin-schedule.service';
import type {
  CancelLogDateBy,
  CancelLogDomainFilter,
} from '@shared/admin-schedule';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { RequirePermission } from '@server/common/guards/permission.guard';
import { isUuid } from '@server/common/utils/is-uuid';
import { AuditInterceptor } from '@server/modules/audit/audit.interceptor';
import {
  ApproveBookingDto,
  ForceCreateScheduleDto,
  ForceUpdateScheduleDto,
} from '@server/dto/booking.dto';
import { getBeijingDateStr, isValidDateStr } from '@shared/booking-window';

@Controller('api/admin')
export class AdminScheduleController {
  constructor(private readonly adminScheduleService: AdminScheduleService) {}

  // ===== 读接口：需 schedule.read（运营/妆造师/调试师/负责人/组长/管理员） =====
  // 此前只有 `@NeedLogin()`：线上调试组长（无 schedule.read）直调即可读全量排班。

  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('schedule')
  async getSchedule(
    @Req() req: Request,
    @Query('date') date?: string,
    @Query('type') type?: string,
    @Query('roomIds') roomIds?: string,
  ) {
    const queryType: 'streamer' | 'makeup' =
      type === 'makeup' ? 'makeup' : 'streamer';
    const parts = roomIds?.split(',').filter(Boolean);
    const roomIdArray =
      parts && parts.length > 0 ? parts : undefined;
    return this.adminScheduleService.getSchedule(
      date,
      queryType,
      roomIdArray,
    );
  }


  /**
   * 房间下拉（只含启用中的房间）。
   *
   * 排班总览此前用 `GET schedule` 的响应来"探测房间集合"，等于为一个下拉跑完整条
   * 日流水线。房间集合与预约、评分、流水、履约无关，单独一个端点即可。
   */
  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('schedule/rooms')
  async listRooms(
    @Query('type') type?: string,
    @Query('weekStart') weekStart?: string,
  ) {
    if (weekStart !== undefined && weekStart !== '' && !isValidDateStr(weekStart)) {
      throw new BadRequestException('weekStart 格式应为 YYYY-MM-DD');
    }
    const queryType: 'streamer' | 'makeup' = type === 'makeup' ? 'makeup' : 'streamer';
    return this.adminScheduleService.listRooms(
      queryType,
      weekStart?.trim() ? weekStart.trim() : undefined,
    );
  }

  /**
   * 周范围排班：1 个请求覆盖 7 天格子 + 维保，替代逐日扇出（7 单日 + 7 维保）。
   * 服务端主库 1 次范围读 + 数仓 1 次范围聚合；历史日期指标命中缓存后不再查数仓。
   */
  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('schedule/weekly-range')
  async getWeeklyRange(
    @Query('startDate') startDate?: string,
    @Query('type') type?: string,
    @Query('roomIds') roomIds?: string,
  ) {
    if (startDate !== undefined && !isValidDateStr(startDate)) {
      throw new BadRequestException('startDate 格式应为 YYYY-MM-DD');
    }
    const queryType: 'streamer' | 'makeup' =
      type === 'makeup' ? 'makeup' : 'streamer';
    const parts = roomIds?.split(',').filter(Boolean);
    const roomIdArray = parts && parts.length > 0 ? parts : undefined;
    return this.adminScheduleService.getWeeklySchedule(
      startDate,
      queryType,
      roomIdArray,
    );
  }

  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('schedule/streamer-search')
  async searchStreamerBookings(
    @Query('weekStart') weekStart?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.adminScheduleService.searchStreamerBookings(weekStart, keyword);
  }

  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('conflicts')
  async getConflicts(
    @Req() req: Request,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const parsedPage = parseInt(page ?? '', 10);
    const parsedSize = parseInt(pageSize ?? '', 10);
    const pageNum =
      Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const pageSizeNum =
      Number.isInteger(parsedSize) && parsedSize > 0
        ? Math.min(parsedSize, 100)
        : 20;
    const requester = {
      userId: req.userContext?.userId,
      userName: req.userContext?.userName,
    };
    return this.adminScheduleService.getConflicts(pageNum, pageSizeNum, requester);
  }

  // ===== 管理接口：仅管理员 =====

  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get('pending-approvals')
  async getPendingApprovals() {
    return this.adminScheduleService.getPendingApprovals();
  }

  /**
   * GET /api/admin/cancel-logs?startDate&endDate&page&pageSize&domain&dateBy
   * 取消记录（主源业务表 cancel_reason；覆盖直播/妆造/调试三域，支持按取消时间或排班日期筛选）
   */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get('cancel-logs')
  async getCancelLogs(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('domain') domain?: string,
    @Query('dateBy') dateBy?: string,
  ) {
    const today = getBeijingDateStr();
    const start = isValidDateStr(startDate ?? '')
      ? (startDate as string)
      : dayjs(today).subtract(29, 'day').format('YYYY-MM-DD');
    const end = isValidDateStr(endDate ?? '') ? (endDate as string) : today;
    if (start > end) {
      throw new BadRequestException('startDate 不能晚于 endDate');
    }
    // 跨度上限：该查询为全量拉取后内存分页（低频业务表），过宽区间会随数据量放大代价
    if (dayjs(end).diff(dayjs(start), 'day') > 92) {
      throw new BadRequestException('取消记录查询跨度最多 92 天，请缩小日期范围');
    }
    const pageNum = Math.max(1, parseInt(page ?? '1', 10) || 1);
    const pageSizeNum = Math.min(
      50,
      Math.max(1, parseInt(pageSize ?? '10', 10) || 10),
    );
    const domainFilter: CancelLogDomainFilter =
      domain === 'live' || domain === 'makeup' || domain === 'debug' ? domain : 'all';
    const dateByFilter: CancelLogDateBy =
      dateBy === 'bookingDate' ? 'bookingDate' : 'cancelledAt';
    return this.adminScheduleService.listCancelLogs({
      startDate: start,
      endDate: end,
      page: pageNum,
      pageSize: pageSizeNum,
      domain: domainFilter,
      dateBy: dateByFilter,
      includeDebug: true,
    });
  }

  /**
   * GET /api/admin/ban-lift-records?domain=live|makeup
   * 解封与豁免记录（整人解封的原因 + 单场豁免的原因与聊天图；#5 留痕展示）
   */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get('ban-lift-records')
  async getBanLiftRecords(@Query('domain') domain?: string) {
    return this.adminScheduleService.listBanLiftRecords(domain);
  }

  @NeedLogin()
  @UseGuards(AdminGuard)
  @Patch('approvals/:id')
  async approveBooking(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: ApproveBookingDto,
  ) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const operatorName = req.userContext?.userName ?? '';
    return this.adminScheduleService.approveBooking(
      id,
      body.action,
      userId,
      operatorName,
      body.reason,
    );
  }

  /**
   * 管理员强制修改排班（房间/日期/时段/主播/状态，带冲突复检）。
   * 审计走服务内显式记录（含变更前后对照，见 updateBooking 尾部），不挂
   * AuditInterceptor——那只能拿到请求体且会造成双行审计（#12）。
   */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Patch('schedule/:bookingId')
  async updateBooking(
    @Param('bookingId') bookingId: string,
    @Body() body: ForceUpdateScheduleDto,
    @Req() req: Request,
  ) {
    if (!isUuid(bookingId)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const operatorName = req.userContext?.userName ?? '';
    return this.adminScheduleService.updateBooking(bookingId, body, userId, operatorName);
  }

  /** 管理员强制删除排班（标记为取消） */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @UseInterceptors(AuditInterceptor)
  @Delete('schedule/:bookingId')
  async deleteBooking(
    @Param('bookingId') bookingId: string,
    @Req() req: Request,
  ) {
    if (!isUuid(bookingId)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const operatorName = req.userContext?.userName ?? '';
    return this.adminScheduleService.deleteBooking(bookingId, userId, operatorName);
  }

  /**
   * 管理员强制删除化妆预约（无已过/状态前置）。
   *
   * 定位（见 docs/adr/0012 与 CONTEXT.md 的「取消」词条）：**异常数据清理的兜底入口**，
   * 物理清理、绕过取消流程级联。它同时是管理员清理**已过**妆造预约的入口——用户侧
   * 取消路径对「已过」**对所有人拒绝**（含管理员），故已过预约不从那一条路清理。
   * 本端点仅用于取消流程无法表达的异常残留。勿给直播域补「对齐」的强删端点：直播域
   * 已有 `DELETE /api/admin/schedule/:bookingId`，多一个入口 = 多一处语义漂移源
   * （ADR-0006：共享规则不共享接口）。
   */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @UseInterceptors(AuditInterceptor)
  @Delete('makeup-bookings/:bookingId')
  async deleteMakeupBooking(
    @Param('bookingId') bookingId: string,
    @Query('reason') reason: string | undefined,
    @Req() req: Request,
  ) {
    if (!isUuid(bookingId)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const operatorName = req.userContext?.userName ?? '';
    return this.adminScheduleService.deleteMakeupBooking(
      bookingId,
      userId,
      operatorName,
      reason,
    );
  }

  /** 管理员强制创建排班 */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Post('schedule/force-create')
  async forceCreateBooking(
    @Req() req: Request,
    @Body() body: ForceCreateScheduleDto,
  ) {
    const userId = req.userContext?.userId ?? '';
    const operatorName = req.userContext?.userName ?? '';
    return this.adminScheduleService.forceCreateBooking(body, userId, operatorName);
  }


  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get('sync-info')
  async getSyncInfo() {
    return this.adminScheduleService.getSyncInfo();
  }
}
