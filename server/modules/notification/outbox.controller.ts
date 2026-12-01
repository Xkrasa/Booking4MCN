import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { OutboxService } from './outbox.service';

@Controller('api/admin/outbox')
export class OutboxController {
  constructor(private readonly outboxService: OutboxService) {}

  /** 管理端：最近投递记录（含状态/重试次数/错误信息） */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get()
  async list(@Query('limit') limit?: string) {
    const items = await this.outboxService.listRecent(
      Math.min(Math.max(Number(limit) || 50, 1), 200),
    );
    return { items };
  }
}
