import { Controller, Get, Post, Query, Body, Req } from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { UseGuards } from '@nestjs/common';
import { AdminOrArtistGuard } from '@server/common/guards/admin-or-artist.guard';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { MakeupAttendanceService } from './makeup-attendance.service';
import {
  AttendanceWaiverDto,
  RecordMakeupAttendanceDto,
} from '@server/dto/booking.dto';

@Controller('api/admin/makeup-attendance')
@UseGuards(AdminOrArtistGuard)
export class MakeupAttendanceController {
  constructor(
    private readonly makeupAttendanceService: MakeupAttendanceService,
  ) {}

  /** 某日已确认妆造预约 + 考勤录入情况 */
  @NeedLogin()
  @Get()
  list(@Query('date') date: string) {
    return this.makeupAttendanceService.list(date);
  }

  /** 录入妆造师实际到岗时间并判定（迟到/违约）；可同步标注人工原因（#15） */
  @NeedLogin()
  @Post()
  record(
    @Req() req: Request,
    @Body() dto: RecordMakeupAttendanceDto,
  ) {
    const operatorName = req.userContext?.userName ?? '';
    const userId = req.userContext?.userId ?? '';
    return this.makeupAttendanceService.record(
      dto.bookingId,
      dto.arriveTime,
      operatorName,
      userId,
      dto.reason ?? '',
    );
  }

  /**
   * GET /api/admin/makeup-attendance/streamer-ledger?keyword=昵称或SphID
   * 妆造域主播履约台账（仅管理员可查）。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('streamer-ledger')
  getStreamerLedger(@Query('keyword') keyword?: string) {
    return this.makeupAttendanceService.getStreamerLedger(keyword ?? '');
  }

  /**
   * POST /api/admin/makeup-attendance/waive
   * 单场违约豁免（#5）：豁免后该场不计入封禁累计、违约记录保留；
   * 折算分低于门槛时系统自动封禁随重算自动解除。
   * 类级 AdminOrArtistGuard 之上再叠 AdminGuard —— 豁免仅管理员可操作（妆造师被拒）。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('waive')
  waive(@Req() req: Request, @Body() dto: AttendanceWaiverDto) {
    return this.makeupAttendanceService.waiveAttendance({
      bookingIds: dto.bookingIds ?? [],
      reason: dto.reason ?? '',
      imageUrl: dto.imageUrl,
      operatorName: req.userContext?.userName ?? '',
      actorUserId: req.userContext?.userId ?? '',
    });
  }
}
