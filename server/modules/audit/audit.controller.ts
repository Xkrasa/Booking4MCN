import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { AuditService } from './audit.service';

@Controller('api/admin/audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  /** 管理端：最近审计记录 */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get()
  async list(@Query('limit') limit?: string) {
    const items = await this.auditService.listRecent(
      Math.min(Math.max(Number(limit) || 100, 1), 500),
    );
    return { items };
  }

  /** 管理端：按预约查询审计记录 */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Get('booking/:bookingId')
  async listByBooking(@Param('bookingId') bookingId: string, @Query('limit') limit?: string) {
    const items = await this.auditService.listByBooking(
      bookingId,
      Math.min(Math.max(Number(limit) || 50, 1), 200),
    );
    return { items };
  }
}
