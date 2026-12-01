import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { ExternalStreamerService } from './external-streamer.service';
import { AdminGuard } from '@server/common/guards/admin.guard';

@Controller('api')
export class ExternalStreamerController {
  constructor(private readonly service: ExternalStreamerService) {}

  /**
   * GET /api/external-streamers — 当前登录运营名下的主播列表（供预约下拉选择）
   * 以 userContext.userName（当前登录用户姓名）匹配外部库的运营姓名字段。
   */
  @Get('external-streamers')
  @NeedLogin()
  async getMyStreamers(@Req() req: Request, @Query('keyword') keyword?: string) {
    const operatorName = req.userContext?.userName ?? '';
    const { items, hasAllAccess } = await this.service.getStreamersByOperator(
      operatorName,
      keyword,
    );
    return { items, operatorName, hasAllAccess };
  }

  /** 数据源诊断（脱敏）— 仅管理员登录可查 */
  @UseGuards(AdminGuard)
  @NeedLogin()
  @Get('external-streamers/diagnostics')
  async getDiagnostics() {
    return this.service.getDiagnostics();
  }
}
