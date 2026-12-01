import { Controller, Get, Post, Body, Param, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';
import { isValidDateStr } from '@shared/booking-window';
import { StreamerScoreService } from './streamer-score.service';
import {
  ImportScoresBodyDto,
} from '@server/dto/booking.dto';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { RequirePermission } from '@server/common/guards/permission.guard';
import { resolveUserRoles } from '@server/common/roles';

@Controller('api')
export class StreamerScoreController {
  constructor(private readonly streamerScoreService: StreamerScoreService) {}

  @Get('streamers')
  @NeedLogin()
  async list(
    @Req() req: Request,
    @Query('keyword') keyword?: string,
  ) {
    // 线上调试组长按「组内主播」取数（数仓组名包含本人姓名）；
    // 其他角色维持既有全量口径，不因本分支收窄运营的可用范围。
    const userId = req.userContext?.userId ?? '';
    const isDebugLeader = resolveUserRoles(userId).includes('debug_leader');
    return this.streamerScoreService.listStreamers(keyword, {
      groupLeaderName: isDebugLeader
        ? (req.userContext?.userName ?? '')
        : undefined,
    });
  }

  @Get('streamers/:sphId')
  @NeedLogin()
  async getScore(@Param('sphId') sphId: string) {
    return this.streamerScoreService.getStreamerScore(sphId);
  }

  /** 管理员手动触发：从外部数仓同步主播评分与周流水到本地表（后台执行，立即回执） */
  @NeedLogin()
  @UseGuards(AdminGuard)
  @Post('admin/scores/sync-warehouse')
  async syncWarehouse() {
    return this.streamerScoreService.triggerManualSyncInBackground();
  }

  @NeedLogin()
  @UseGuards(AdminGuard)
  @Post('admin/scores/import')
  async importScores(@Body() body: ImportScoresBodyDto) {
    return this.streamerScoreService.importScores(body.items);
  }

  /** 数据看板（登录用户/运营只读）
   * 设计意图：看板全员可见（用户 2026-09-09 确认），无需 AdminGuard，勿顺手补上
   */
  @Get('admin/dashboard')
  @NeedLogin()
  async getDashboard(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    // 非法日期直传 PG date 比较会炸成 500（22008），入口就按 400 拒绝
    if ((startDate && !isValidDateStr(startDate)) || (endDate && !isValidDateStr(endDate))) {
      throw new BadRequestException('startDate/endDate 应为合法的 YYYY-MM-DD 日历日期');
    }
    return this.streamerScoreService.getDashboard(startDate, endDate);
  }

  /** 本周流水排名（登录用户/运营只读）
   * 设计意图：看板全员可见（用户 2026-09-09 确认），无需 AdminGuard，勿顺手补上
   */
  @Get('admin/dashboard/weekly-revenue')
  @NeedLogin()
  async getWeeklyRevenue(@Query('limit') limit?: string) {
    // 下界钳制：负数 limit 会穿透到 slice(0, -N) 静默裁掉末尾 N 名
    const n = limit ? Math.max(1, Math.min(Number(limit) || 50, 200)) : 50;
    return this.streamerScoreService.getWeeklyRevenue(n);
  }

  /** 主播周期榜（日/月/年 × 流水/时长，全量数仓口径；三维度均在界面暴露，见 ADR-0021）
   *
   * 与 `/admin/dashboard/weekly-revenue` 是**两套口径**：那个只算本周有预约的主播且有估算兜底，
   * 这个全量且绝不折算——名字与响应类型都刻意不同。
   *
   * 门禁：这里**额外**挂 `schedule.read`（旧看板端点只有登录），因为本榜是全量数仓口径，
   * 暴露面比旧周榜（仅本周有预约的主播）更宽。线上调试组长没有 `schedule.read`，界面上
   * 已被重定向走，但直调仍会拿到全量榜——所以门必须落在这层，不能只靠前端。
   */
  @RequirePermission('schedule.read')
  @Get('admin/dashboard/streamer-rank')
  @NeedLogin()
  async getStreamerRank(
    @Query('dimension') dimension?: string,
    @Query('metric') metric?: string,
    @Query('anchor') anchor?: string,
  ) {
    if (dimension !== undefined && !['day', 'week', 'month', 'year'].includes(dimension)) {
      throw new BadRequestException('dimension 只能是 day / week / month / year');
    }
    if (metric !== undefined && !['revenue', 'duration'].includes(metric)) {
      throw new BadRequestException('metric 只能是 revenue / duration');
    }
    // 非法日期直传 PG 会炸成 500（22008），入口按 400 拒绝
    if (anchor !== undefined && !isValidDateStr(anchor)) {
      throw new BadRequestException('anchor 应为合法的 YYYY-MM-DD 日历日期');
    }
    const dim =
      dimension === 'day' || dimension === 'week' || dimension === 'year' ? dimension : 'month';
    const picked = metric === 'duration' ? 'duration' : 'revenue';
    return this.streamerScoreService.getStreamerRank(dim, picked, anchor);
  }

  /** 运营组看板（日/周/月维度，登录用户/运营只读）
   * 设计意图：看板全员可见（用户 2026-09-09 确认），无需 AdminGuard，勿顺手补上
   */
  @Get('admin/dashboard/operator-group')
  @NeedLogin()
  async getOperatorGroupStats(
    @Query('dimension') dimension?: string,
    @Query('date') date?: string,
  ) {
    const dim =
      dimension === 'day' ? 'day' : dimension === 'month' ? 'month' : 'week';
    return this.streamerScoreService.getOperatorGroupStats(dim, date);
  }
}

