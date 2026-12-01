import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Query,
  Body,
  Param,
  Req,
  UseGuards,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { isUuid } from '@server/common/utils/is-uuid';
import { canCreateBooking } from '@server/common/roles';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { MakeupBookingService } from './makeup-booking.service';
import {
  CreateMakeupBookingDto,
  UpdateMakeupEffectDto,
  CancelBookingDto,
} from '@server/dto/booking.dto';

@Controller('api')
export class MakeupBookingController {
  constructor(private readonly makeupBookingService: MakeupBookingService) {}

  @NeedLogin()
  @Get('makeup-rooms')
  async getRooms() {
    return this.makeupBookingService.getMakeupRooms();
  }

  @Get('makeup-bookings')
  @NeedLogin()
  async getBookings(@Query('date') date: string, @Query('roomId') roomId: string) {
    return this.makeupBookingService.getBookings(date ?? '', roomId ?? '');
  }

  @Get('makeup-bookings/mine')
  @NeedLogin()
  async getMine(@Req() req: Request, @Query('status') status: string) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.makeupBookingService.getMyBookings(userId, status ?? 'all', userName);
  }

  /** 新人试妆预检：当日该昵称是否存在试播排班 */
  @Get('makeup-bookings/trial-check')
  @NeedLogin()
  async checkTrial(
    @Query('bookingDate') bookingDate: string,
    @Query('nickname') nickname: string,
  ) {
    return this.makeupBookingService.checkTrialBooking(bookingDate ?? '', nickname ?? '');
  }

  /** 主播妆造预检：当日该主播是否有直播排班（前端提交前调用，避免晦涩 400） */
  @Get('makeup-bookings/live-check')
  @NeedLogin()
  async checkLive(
    @Query('bookingDate') bookingDate: string,
    @Query('sphId') sphId: string,
    @Query('nickname') nickname: string,
  ) {
    return this.makeupBookingService.checkLiveBooking(
      bookingDate ?? '',
      sphId ?? '',
      nickname ?? '',
    );
  }

  @Post('makeup-bookings')
  @NeedLogin()
  async create(@Req() req: Request, @Body() body: CreateMakeupBookingDto) {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    // 服务端角色守卫（与直播单约/批量/联动、调试四个创建端点同形）：仅运营/管理员可发起，白名单 fail-closed
    if (!canCreateBooking(userId)) {
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }
    return this.makeupBookingService.createBooking(body, userId, userName);
  }

  @Patch('makeup-bookings/:id/cancel')
  @NeedLogin()
  async cancel(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: CancelBookingDto,
  ) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.makeupBookingService.cancelBooking(id, userId, dto.reason, userName);
  }

  @Patch('makeup-bookings/:id/effect')
  @NeedLogin()
  async updateEffect(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: UpdateMakeupEffectDto,
  ) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    return this.makeupBookingService.updateMakeupEffect(id, body, userId, userName);
  }

  /** 主播妆造封禁列表（仅管理员） */
  @Get('admin/makeup-bans')
  @NeedLogin()
  @UseGuards(AdminGuard)
  async listBans() {
    return this.makeupBookingService.listMakeupBans();
  }

  /** 解除主播妆造封禁（仅管理员；写豁免记录留痕，违约记录保留；可选填解除原因） */
  @Delete('admin/makeup-bans/:id')
  @NeedLogin()
  @UseGuards(AdminGuard)
  async unban(
    @Param('id') id: string,
    @Query('reason') reason: string | undefined,
    @Req() req: Request,
  ) {
    if (!isUuid(id)) {
      throw new BadRequestException('参数格式错误');
    }
    const operatorName = req.userContext?.userName ?? '';
    return this.makeupBookingService.unbanMakeup(id, operatorName, reason ?? '');
  }
}
