import { BadRequestException, Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { NeedLogin } from '@server/platform';
import { LiveWallService } from './live-wall.service';
import { RequirePermission } from '@server/common/guards/permission.guard';
import { isValidDateStr } from '@shared/booking-window';

/**
 * 直播间大屏（只读）。
 *
 * 权限刻意分成两个点位：
 * - 房间墙 `/api/live-wall` 要 `live_wall.read`——妆造师与调试师持有 `schedule.read` 但没有
 *   这个点位，否则挂电视的经营大屏会对所有能进排班总览的角色敞开。
 * - 「本周预约」抽屉要 `schedule.read`——它和排班总览读的是同一类数据，而 `live_wall.read`
 *   的四个持有者全部同时持有 `schedule.read`（单测守住这条不变量），所以不会出现抽屉 403。
 */
@Controller('api/live-wall')
export class LiveWallController {
  constructor(
    private readonly liveWallService: LiveWallService,
    private readonly settingsService: SystemSettingsService,
  ) {}

  private async assertEnabled() {
    if (!(await this.settingsService.getCurrentSettings()).enableLiveWall) {
      throw new ForbiddenException('直播墙模块已停用');
    }
  }

  @RequirePermission('live_wall.read')
  @NeedLogin()
  @Get()
  async getWall() {
    await this.assertEnabled();
    return this.liveWallService.getWall();
  }

  @RequirePermission('schedule.read')
  @NeedLogin()
  @Get('streamer-week')
  async getStreamerWeek(
    @Query('sphId') sphId?: string,
    @Query('weekStart') weekStart?: string,
  ) {
    // 这是直播墙抽屉与排班查看共用的主播周数据查询，不属于大屏开关。
    // 停用直播墙仍允许 schedule.read 持有者读取既有排班，不能误伤管理端历史查询。
    const trimmed = sphId?.trim();
    if (!trimmed) {
      throw new BadRequestException('sphId 必填');
    }
    // 非法日期直传会落到 PG date 比较上炸成 500，入口一律 400
    if (weekStart !== undefined && !isValidDateStr(weekStart)) {
      throw new BadRequestException('weekStart 应为合法的 YYYY-MM-DD 日期');
    }
    return this.liveWallService.getStreamerWeek(trimmed, weekStart);
  }

  /**
   * 大屏子页「本周榜单」。门禁与房间墙一致（`live_wall.read`）——榜单是大屏的一部分，
   * 不是排班数据的新暴露面；四个点位持有者都同时持有 `schedule.read`（单测守住），
   * 行内展开的 streamer-week 不会因此 403。
   */
  @RequirePermission('live_wall.read')
  @NeedLogin()
  @Get('weekly-rank')
  async getWeeklyRank(@Query('metric') metric?: string) {
    await this.assertEnabled();
    if (metric !== undefined && metric !== 'revenue' && metric !== 'duration') {
      throw new BadRequestException('metric 只能是 revenue / duration');
    }
    return this.liveWallService.getWeeklyRank(
      metric === 'duration' ? 'duration' : 'revenue',
    );
  }
}
