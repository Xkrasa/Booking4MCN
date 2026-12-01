import {
  Controller,
  Get,
  Patch,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { LiveAttendanceService } from './live-attendance.service';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { isUuid } from '@server/common/utils/is-uuid';
import {
  AttendanceWaiverDto,
  ManualBanDto,
  UnbanMonthlyDto,
  UpdateLiveAttendanceDto,
} from '@server/dto/booking.dto';

@Controller('api/live-attendance')
export class LiveAttendanceController {
  constructor(private readonly service: LiveAttendanceService) {}

  /**
   * GET /api/live-attendance/list?date=YYYY-MM-DD
   * 查询指定日期（默认昨天·北京时间）已确认直播预约及当前考勤判定，供管理端「直播考勤」展示与人工修订。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('list')
  async listByDate(@Query('date') date?: string) {
    return this.service.listByDate(date);
  }

  /**
   * GET /api/live-attendance/check?date=YYYY-MM-DD
   * 自动判定指定日期（默认昨天·北京时间）直播预约的考勤：直播时长 vs 预约时长。
   * 仅管理员可查。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('check')
  async check(@Query('date') date?: string) {
    return this.service.check(date);
  }

  /**
   * PATCH /api/live-attendance/:bookingId
   * 管理员修改直播预约考勤状态（守约 / 迟到 / 违约），也可只标注人工原因（#15）
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Patch(':bookingId')
  async updateAttendance(
    @Param('bookingId') bookingId: string,
    @Body() body: UpdateLiveAttendanceDto,
    @Req() req: Request,
  ) {
    if (!isUuid(bookingId)) {
      throw new BadRequestException('参数格式错误');
    }
    const operatorName = req.userContext?.userName ?? '';
    return this.service.updateAttendance(bookingId, body, operatorName);
  }

  /**
   * GET /api/live-attendance/banned-streamers/detail
   * 封禁列表 + 违规场次明细（仅管理员；普通预警链路仍用 banned-streamers）
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('banned-streamers/detail')
  async getBannedStreamersWithViolations() {
    return this.service.getBannedStreamersWithViolations();
  }

  /**
   * GET /api/live-attendance/streamer-ledger?keyword=昵称或SphID
   * 主播履约台账（管理端）：该主播全部违约/迟到场次（含已豁免）+ 按月折算 + 当前封禁状态。
   * 不受封禁状态影响——封禁到期或派生消失后，历史场次仍可查、仍可逐场豁免。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('streamer-ledger')
  async getStreamerLedger(@Query('keyword') keyword?: string) {
    return this.service.getStreamerLedger(keyword ?? '');
  }

  /**
   * GET /api/live-attendance/banned-streamers
   * 获取自然月阶梯封禁与手动封禁的主播列表（登录用户可读，保障预约页预警对普通运营可见）
   */
  @NeedLogin()
  @Get('banned-streamers')
  async getBannedStreamers() {
    return this.service.getBannedStreamers();
  }

  /**
   * POST /api/live-attendance/unban-monthly
   * 管理员解除某主播指定自然月的阶梯封禁（写豁免记录，违约记录保留；可选填解除原因）
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('unban-monthly')
  async unbanMonthly(
    @Body() body: UnbanMonthlyDto,
    @Req() req: Request,
  ) {
    const operatorName = req.userContext?.userName ?? '';
    return this.service.unbanMonthly(
      body.sphId ?? '',
      body.nickname ?? '',
      body.month ?? '',
      body.banDays === undefined ? undefined : Number(body.banDays),
      operatorName,
      body.reason ?? '',
    );
  }

  /**
   * POST /api/live-attendance/waive
   * 单场违约豁免（#5）：豁免后该场不计入月阶梯折算、违约记录保留；
   * 不达阈值时月阶梯封禁随派生重算自动解除。仅管理员。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('waive')
  async waive(@Body() body: AttendanceWaiverDto, @Req() req: Request) {
    return this.service.waiveAttendance({
      bookingIds: body.bookingIds ?? [],
      reason: body.reason ?? '',
      imageUrl: body.imageUrl,
      operatorName: req.userContext?.userName ?? '',
      actorUserId: req.userContext?.userId ?? '',
    });
  }

  /**
   * POST /api/live-attendance/manual-ban
   * 管理员手动封禁主播
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('manual-ban')
  async manualBan(
    @Body() body: ManualBanDto,
    @Req() req: Request,
  ) {
    const operatorName = req.userContext?.userName ?? '';
    return this.service.manualBan(
      body.sphId ?? '',
      body.nickname ?? '',
      body.reason ?? '',
      operatorName,
    );
  }

  /**
   * DELETE /api/live-attendance/manual-ban/:id
   * 管理员解除手动封禁
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Delete('manual-ban/:id')
  async unbanManual(@Param('id') id: string) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    return this.service.unbanManual(id);
  }
}
