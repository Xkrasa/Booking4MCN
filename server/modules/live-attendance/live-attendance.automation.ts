import { Logger } from '@nestjs/common';
import { Automation, BindTrigger } from '@server/platform';
import { LiveAttendanceService } from './live-attendance.service';

/**
 * 每日考勤自动判定与复检（cron 触发器绑定）
 *
 * ⚠️ **实际 cron 在平台侧配置**（本文档与代码只写语义，改动请同步两处）：
 * - `daily_live_attendance_check`：**每天 12:00**（Asia/Shanghai）判定前一天考勤
 *   （对比外部直播时长与预约时长，attendance_log 幂等去重）。
 * - `daily_live_attendance_check_evening`：**每天 14:00 / 16:00 / 18:00 三次**复检与纠偏
 *   （2026-09-29 起由「18:00 单次」改为三次）：对前一天做幂等复判，并对近 3 天被判
 *   breach/late 的场次重新拉数仓核对，达标即自动纠偏为守约。
 *   触发频率提高的背景：数仓当天数据常在 12:00 判定时尚未就绪，导致整批误判 breach，
 *   等在 18:00 才纠偏——期间误判的 breach 会参与月度封禁计分。
 *   触发器名保留 `_evening`（既有绑定名不改），实际跑三次。
 *
 * 数据源 live_daily_stats 为累计数据。
 */
@Automation()
export class LiveAttendanceAutomationService {
  private readonly logger = new Logger(LiveAttendanceAutomationService.name);

  constructor(private readonly attendanceService: LiveAttendanceService) {}

  @BindTrigger('daily_live_attendance_check')
  async dailyCheck() {
    this.logger.log('开始执行每日中午（12:00）考勤判定与纠偏任务');
    await this.executeCheck('中午 12:00');
  }

  /** 名称保留 `_evening`（平台触发器同名、不可改），实际 cron 为 14/16/18 三次 */
  @BindTrigger('daily_live_attendance_check_evening')
  async dailyEveningCheck() {
    this.logger.log('开始执行每日复检（14:00 / 16:00 / 18:00）与纠偏任务');
    await this.executeCheck('复检 14/16/18 点');
  }

  private async executeCheck(tag: string) {
    try {
      const result = await this.attendanceService.check();
      if (result.skippedReason === 'data_not_ready') {
        this.logger.warn(
          `[${tag}] 考勤判定跳过：${result.date} 数仓数据未就绪（等下一次触发重试）`,
        );
        return;
      }
      this.logger.log(
        `[${tag}] 考勤判定完成：${result.date} 共 ${result.total} 场，` +
          `守约 ${result.onTime} / 迟到早退 ${result.late} / 违约 ${result.noShow}，` +
          `本次新增/更新 ${result.updated} 场`,
      );
    } catch (error) {
      this.logger.error(
        `[${tag}] 考勤判定失败`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
