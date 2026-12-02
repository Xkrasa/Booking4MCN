import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { isUuid } from '@server/common/utils/is-uuid';
import { InAppNotificationService } from './in-app-notification.service';

@Controller('api/notifications/in-app')
export class InAppNotificationController {
  constructor(
    private readonly inAppNotificationService: InAppNotificationService,
  ) {}

  @NeedLogin()
  @Get()
  async list(@Req() req: Request, @Query('limit') limit?: string) {
    const userId = req.userContext?.userId ?? '';
    return this.inAppNotificationService.listForUser(
      userId,
      limit ? Number(limit) : undefined,
    );
  }

  @NeedLogin()
  @Patch(':id/read')
  async markRead(@Req() req: Request, @Param('id') id: string) {
    if (!isUuid(id)) {
      throw new BadRequestException('通知 ID 格式错误');
    }
    const userId = req.userContext?.userId ?? '';
    return this.inAppNotificationService.markRead(userId, id);
  }

  @NeedLogin()
  @Post('read-all')
  async markAllRead(@Req() req: Request) {
    const userId = req.userContext?.userId ?? '';
    return this.inAppNotificationService.markAllRead(userId);
  }
}
