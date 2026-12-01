import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { canCreateDebugBooking } from '@server/common/roles';
import {
  AppealDebugBanDto,
  BatchToggleDebugSlotsDto,
  CancelDebugBookingDto,
  ConfirmDebugBookingDto,
  CreateDebugBookingDto,
  FeedbackDebugBookingDto,
  LiftDebugBanDto,
  ResolveDebugBanAppealDto,
  ToggleDebugSlotDto,
} from '@server/dto/debug-booking.dto';
import { DebugBookingService } from './debug-booking.service';
import { DebugBanService } from './debug-ban.service';

@Controller('api')
export class DebugBookingController {
  constructor(
    private readonly debugBookingService: DebugBookingService,
    // 封禁相关端点直接由封禁服务承载：不做「调试预约服务代为转发」的中间人
    private readonly debugBanService: DebugBanService,
  ) {}

  /** 调试档期视图：某日在岗调试师 × 9 档及其状态（登录用户） */
  @NeedLogin()
  @Get('debug-bookings')
  async getSchedule(@Query('date') date: string) {
    return this.debugBookingService.getSchedule(date);
  }

  /** 调试师本人当日排班（只返回自己一行；非调试师返回 technician=null） */
  @NeedLogin()
  @Get('debug-bookings/my-schedule')
  async getMySchedule(
    @Req() req: Request,
    @Query('date') date: string,
  ) {
    return this.debugBookingService.getMySchedule(
      req.userContext?.userId ?? '',
      date,
    );
  }

  /** 管理端：时段管控档期板（全量在职调试师 × 9 档，含休息态） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('admin/debug-slots')
  async getAdminSlotBoard(@Query('date') date: string) {
    return this.debugBookingService.getAdminSlotBoard(date);
  }

  /** 管理端：切换单个档位的开放状态（服务端决定写加开还是写调休） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Patch('admin/debug-slots/toggle')
  async toggleSlot(
    @Req() req: Request,
    @Body() dto: ToggleDebugSlotDto,
  ) {
    return this.debugBookingService.toggleSlot(
      {
        date: dto.date,
        technicianId: dto.technicianId,
        slotIndex: Number(dto.slotIndex),
      },
      {
        userId: req.userContext?.userId ?? '',
        userName: req.userContext?.userName ?? '',
      },
    );
  }

  /** 管理端：批量开放或关闭多个调试师档位 */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Post('admin/debug-slots/batch-toggle')
  async batchToggleSlots(
    @Req() req: Request,
    @Body() dto: BatchToggleDebugSlotsDto,
  ) {
    return this.debugBookingService.batchToggleSlots(
      {
        date: dto.date,
        action: dto.action,
        items: dto.items.map((item) => ({
          technicianId: item.technicianId,
          slotIndex: Number(item.slotIndex),
        })),
        reason: dto.reason,
      },
      {
        userId: req.userContext?.userId ?? '',
        userName: req.userContext?.userName ?? '',
      },
    );
  }

  /** 创建调试预约：每次提交只对应一个场次（登录用户） */
  @NeedLogin()
  @Post('debug-bookings')
  async createBooking(
    @Req() req: Request,
    @Body() dto: CreateDebugBookingDto,
  ) {
    const userId = req.userContext?.userId ?? '';
    // 服务端角色守卫（票 03+22①，2026-10-13 加线上调试组长）：
    // 运营/管理员/线上调试组长可发起，白名单 fail-closed。
    // 线上组长只能走调试域（直播/妆造端点仍走 canCreateBooking，见 roles.ts）。
    if (!canCreateDebugBooking(userId)) {
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }
    return this.debugBookingService.createBooking(dto, {
      userId,
      userName: req.userContext?.userName ?? '',
    });
  }

  /**
   * 待确认列表（管理端）：已结束但调试师仍未确认的档期，超 24 小时的高亮。
   * 管理员据此提示或补录；该列表**不计爽约、也不触发封禁**。
   */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('admin/debug-bookings/awaiting-confirmation')
  async listAwaitingConfirmation() {
    return this.debugBookingService.listAwaitingConfirmation();
  }

  /** 反馈缺失清单（管理员）：已调试、超 24 小时仍缺反馈的档期 */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('admin/debug-bookings/feedback-gaps')
  async listFeedbackGaps() {
    return this.debugBookingService.listFeedbackGaps();
  }

  /** 封禁记录列表（管理员；含触发场次，含已解除与已到期） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('admin/debug-bans')
  async listBans() {
    return this.debugBanService.listBans();
  }

  /** 管理员解除封禁（永久档的唯一出口；定时档到期会自行失效） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Patch('admin/debug-bans/:id/lift')
  async liftBan(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: LiftDebugBanDto,
  ) {
    return this.debugBanService.liftBan(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /** 管理员裁定申诉：通过则解除对应封禁（含永久），驳回则维持（均不改变累计爽约数） */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Patch('admin/debug-bans/:id/appeal')
  async resolveAppeal(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: ResolveDebugBanAppealDto,
  ) {
    return this.debugBanService.resolveAppeal(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /** 我的封禁记录与累计爽约进度（登录用户） */
  @NeedLogin()
  @Get('debug-bans/mine')
  async getMyBans(@Req() req: Request) {
    return this.debugBanService.getMyBans(req.userContext?.userName ?? '');
  }

  /** 运营提交封禁申诉（文字说明） */
  @NeedLogin()
  @Post('debug-bans/:id/appeal')
  async submitAppeal(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: AppealDebugBanDto,
  ) {
    return this.debugBanService.submitAppeal(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /**
   * 调试反馈预检（登录用户）：名下是否有超 24 小时未上传反馈的档期。
   * 供前端在填表前提示"补传后才能再约"。
   */
  @NeedLogin()
  @Get('debug-bookings/feedback-hold')
  async getFeedbackHold(@Req() req: Request) {
    return this.debugBookingService.getFeedbackHold(
      req.userContext?.userName ?? '',
    );
  }

  /**
   * 上传调试反馈（预约运营；管理员可代传以解除挂起）。
   * 仅「已调试」的档期可传；超 24 小时仍可补传，补传即解除挂起。
   */
  @NeedLogin()
  @Patch('debug-bookings/:id/feedback')
  async submitFeedback(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: FeedbackDebugBookingDto,
  ) {
    return this.debugBookingService.submitFeedback(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /**
   * 调试确认（调试师本人；管理员可补录／更正）。
   * 档期开始即可确认（不必等结束）；结果与预约状态正交。
   */
  @NeedLogin()
  @Patch('debug-bookings/:id/confirm')
  async confirmBooking(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: ConfirmDebugBookingDto,
  ) {
    return this.debugBookingService.confirmBooking(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /**
   * 取消调试预约（登录用户）。
   * 运营仅可在档期开始前取消；管理员豁免时间限制（强制取消，记审计）。
   */
  @NeedLogin()
  @Patch('debug-bookings/:id/cancel')
  async cancelBooking(
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto: CancelDebugBookingDto,
  ) {
    return this.debugBookingService.cancelBooking(id, dto, {
      userId: req.userContext?.userId ?? '',
      userName: req.userContext?.userName ?? '',
    });
  }

  /** 我的调试预约（登录用户） */
  @NeedLogin()
  @Get('debug-bookings/mine')
  async getMyBookings(@Req() req: Request, @Query('status') status = 'all') {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.debugBookingService.getMyBookings(userId, status, userName);
  }

  /**
   * 新人判定预检：决定「新人主播」人群是否可选（与档位无关，选定主播即可调用）。
   */
  @NeedLogin()
  @Get('debug-bookings/newbie-check')
  async checkNewbie(
    @Query('bookingDate') bookingDate: string,
    @Query('nickname') nickname = '',
  ) {
    return this.debugBookingService.checkNewbie(bookingDate, nickname);
  }

  /**
   * 匹配预览（ADR-0022）：提交前给出候选直播间、线上标识与撞档裁决。
   *
   * **不是门禁**——资格前置已取消，没有同时段直播预约也能提交；这里只把后果提前说清楚。
   * 带 `technicianId` 时才计算撞档裁决（`occupancy`），不带就只回答匹配部分。
   */
  @NeedLogin()
  @Get('debug-bookings/match-preview')
  async previewMatch(
    @Query('bookingDate') bookingDate: string,
    @Query('slotIndex') slotIndex: string,
    @Query('sphId') sphId?: string,
    @Query('nickname') nickname?: string,
    @Query('technicianId') technicianId?: string,
  ) {
    return this.debugBookingService.previewMatch({
      bookingDate,
      slotIndex,
      sphId,
      nickname,
      technicianId,
    });
  }
}
