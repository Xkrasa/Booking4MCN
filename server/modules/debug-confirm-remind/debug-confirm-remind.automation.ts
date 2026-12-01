import { Inject, Logger, type OnModuleInit } from '@nestjs/common';
import { getAppPublicUrl } from '@server/common/app-url';
import {
  Automation,
  BindTrigger,
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { debugBooking } from '@server/database/schema';
import { ACTIVE_DEBUG_BOOKING_STATUSES } from '@shared/booking-status';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  DEBUG_CONFIRM_REMIND_DELAY_MINUTES,
  DEBUG_SLOTS,
  DEBUG_SLOT_MINUTES,
  getDebugSlotName,
} from '@shared/debug-booking';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { resolveDebugTechnicianStaff } from '@server/common/staff-registry';

/**
 * 调试确认提醒（档期开始后 15 分钟催办）。
 *
 * 与运营反馈提醒（结束后 15 分钟）是两条独立提醒：
 * - 本条发给**调试师**，目的是「档期已开始，请提交到场确认」；
 *   只提醒尚未确认（verdict 为空）的预约。
 * - 到场前的「即将开始」提示由新建预约通知承担（「请提前 15 分钟到场准备」）。
 * - 运营反馈提醒仍由 `debug-feedback-remind` 负责，保持结束 + 15 分钟不变。
 *
 * ## 为什么只有一个触发器
 *
 * 九档的开始时刻是 15:00-23:00 每小时整点，延后 15 分钟即 15:15-23:15，
 * 全部落在「每小时第 15 分」。平台侧只需一个 `15 15-23 * * *` 的 cron，
 * handler 按当前时刻推算「15 分钟前开始的是哪一档」——
 * 比维护九个触发器少八次配置漂移的机会。
 *
 * ## 为什么是 v2 新触发器 + 保留旧绑定
 *
 * 提醒时点从「开始前 15 分钟」（cron `45 14-22`）改为「开始后 15 分钟」时，
 * 平台控制台**不支持修改已有触发器的 cron，只能新建**——于是新建
 * `debug_confirm_remind_v2`（`15 15-23`）接管，旧 `debug_confirm_remind`
 * 若控制台也删不掉/禁不了，它会继续在每小时第 45 分打点。
 * 为此 `resolveReminderSlot` 的匹配从「目标分钟落在档位区间内」**收窄到
 * 「距档位开始 ≤ ±2 分钟」**：旧触发点打来时目标分钟距任何档位开始都有 30 分钟，
 * 落空跳过（预期空转，不报错也不错发）；新触发点 :15 距开始时刻精确命中。
 *
 * ⚠️ 平台侧必须存在 `debug_confirm_remind_v2` 触发器（Asia/Shanghai，cron `15 15-23 * * *`），
 * 代码里只有同名绑定；触发器不存在时功能**静默失效**，启动自检会打印提示。
 * 平台侧新建触发器的名字必须与绑定名**逐字一致**。
 */

/** 现役平台触发器绑定名（新建于平台控制台，cron `15 15-23 * * *`） */
export const DEBUG_CONFIRM_REMIND_TRIGGER = 'debug_confirm_remind_v2';

/** 退役平台触发器绑定名（旧 cron `45 14-22 * * *`；控制台不支持改 cron，保留绑定空转） */
export const DEBUG_CONFIRM_REMIND_LEGACY_TRIGGER = 'debug_confirm_remind';

/** 退役触发器的打点分钟（每小时第 45 分），用于日志区分「预期空转」与真正的异常触发时刻 */
const LEGACY_FIRE_MINUTE = 45;

/** 档位开始时刻的匹配容差（分钟）：容忍触发器晚到的正常抖动，同时让 :45 退役打点（差 30 分钟）落空 */
const DEBUG_CONFIRM_REMIND_MATCH_TOLERANCE_MINUTES = 2;
@Automation()
export class DebugConfirmRemindAutomationService implements OnModuleInit {
  private readonly logger = new Logger(
    DebugConfirmRemindAutomationService.name,
  );

  private get APP_URL(): string {
    return getAppPublicUrl();
  }

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly outboxService: OutboxService,
    private readonly openIdResolver: FeishuOpenIdResolver,
  ) {}

  onModuleInit(): void {
    this.logger.log(
      '[调试确认提醒] 平台侧触发器：debug_confirm_remind_v2（cron 15 15-23 * * *，不存在则功能静默失效）；' +
        '旧 debug_confirm_remind（45 14-22 * * *）已退役，控制台若可禁用请禁用；未禁用时其 :45 打点会被匹配规则空转跳过',
    );
  }

  triggerName(): string {
    return DEBUG_CONFIRM_REMIND_TRIGGER;
  }

  /**
   * 触发器入口。失败不得让 handler reject（平台会把该次执行记为失败并静默丢掉本档提醒），
   * 统一落 `runtime_error_log`，由每日错误日报带出。
   */
  async remind(): Promise<number> {
    try {
      return await this.remindInner();
    } catch (error) {
      const message = (error as Error)?.message || String(error);
      this.logger.error(`[调试确认提醒] 执行失败：${message}`);
      try {
        const fingerprint =
          `debug_confirm_remind:${getBeijingDateStr()}`.slice(0, 200);
        await this.db.execute(sql`
          INSERT INTO runtime_error_log (fingerprint, source, message)
          VALUES (${fingerprint}, 'automation', ${`调试确认提醒失败：${message}`.slice(0, 1000)})
          ON CONFLICT (fingerprint) DO UPDATE SET
            occurrence_count = runtime_error_log.occurrence_count + 1
        `);
      } catch (logError) {
        this.logger.error(
          `[调试确认提醒] 失败打点写入失败：${(logError as Error)?.message}`,
        );
      }
      return 0;
    }
  }

  private async remindInner(): Promise<number> {
    const now = new Date();
    const slot = resolveReminderSlot(now);
    if (!slot) {
      if (beijingMinuteOfDay(now) % 60 === LEGACY_FIRE_MINUTE) {
        // 退役触发器（每小时第 45 分）打点：匹配规则已收窄，落到这里属预期空转
        this.logger.log(
          '[调试确认提醒] 旧触发点（每小时第 45 分）已退役，由 debug_confirm_remind_v2（第 15 分）接管，跳过',
        );
      } else {
        this.logger.warn(
          `[调试确认提醒] 当前时刻（北京时间 ${formatBeijingClock(now)}）不在任何提醒点位，跳过`,
        );
      }
      return 0;
    }
    const bookingDate = getBeijingDateStr(now);

    const rows = await this.db
      .select({
        id: debugBooking.id,
        technicianId: debugBooking.technicianId,
        technicianName: debugBooking.technicianName,
        streamerNickname: debugBooking.streamerNickname,
      })
      .from(debugBooking)
      .where(
        and(
          eq(debugBooking.bookingDate, bookingDate),
          eq(debugBooking.slotIndex, slot.index),
          inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
          isNull(debugBooking.verdict),
        ),
      );

    if (rows.length === 0) {
      this.logger.log(
        `[调试确认提醒] ${bookingDate} ${slot.name} 无待确认预约，跳过`,
      );
      return 0;
    }

    let queued = 0;
    for (const row of rows) {
      const staff = resolveDebugTechnicianStaff(row.technicianId);
      const resolved = await this.openIdResolver.resolveStaffOpenId({
        name: staff?.name ?? row.technicianName,
        userId: staff?.userId ?? '',
        openId: staff?.openId ?? null,
      });
      const openId = resolved.openId?.trim();
      if (!openId) {
        this.logger.warn(
          `[调试确认提醒] 调试师 ${staff?.name ?? row.technicianName} 未配置 open_id，跳过该收件人`,
        );
        continue;
      }
      const text = [
        '调试档期已开始，请提交到场确认：',
        `日期：${bookingDate}`,
        `档期：${getDebugSlotName(slot.index)}`,
        `主播：${row.streamerNickname}`,
        `档期已开始 ${DEBUG_CONFIRM_REMIND_DELAY_MINUTES} 分钟，请在「调试预约 → 我的调试任务」提交到场确认；如主播未到场，请按实际情况勾选。`,
        `直播间预约系统：${this.APP_URL}`,
      ].join('\n');

      const res = await this.outboxService.enqueueText([openId], text, {
        idempotencyKey: `debug_confirm_remind:${row.id}`,
        relatedBookingId: row.id,
      });
      if (!res.inserted && res.error) {
        const reason =
          res.error instanceof Error ? res.error.message : String(res.error);
        this.logger.error(
          `[调试确认提醒] ${bookingDate} ${slot.name} ${row.streamerNickname} 入队失败：${reason}`,
        );
        continue;
      }
      queued += 1;
    }

    this.logger.log(
      `[调试确认提醒] ${bookingDate} ${slot.name} 已入队 ${queued}/${rows.length} 条提醒`,
    );
    return queued;
  }

  /** 现役触发器：每小时第 15 分（15:15-23:15），开始后 15 分钟催确认。平台侧按此名新建，名字必须逐字一致 */
  @BindTrigger(DEBUG_CONFIRM_REMIND_TRIGGER)
  async remindSlot(): Promise<void> {
    await this.remind();
  }

  /**
   * 退役触发器：旧 cron `45 14-22`（提醒时点改「开始后 15 分钟」时控制台不支持改 cron，由 v2 接管）。
   * 保留绑定让 ：45 打点走匹配规则空转跳过（而不是平台侧记执行失败）；控制台若可禁用/删除请处理掉。
   */
  @BindTrigger(DEBUG_CONFIRM_REMIND_LEGACY_TRIGGER)
  async remindSlotLegacy(): Promise<void> {
    await this.remind();
  }
}

/**
 * 此刻触发时，15 分钟前开始的是哪一档。
 *
 * 匹配是「距档位开始 ≤ ±2 分钟」的**精确命中**而不是「落在档位区间内」：
 * 退役的旧触发器仍在每小时第 45 分打点（控制台不支持改 cron），其目标分钟
 * 距任何档位开始都差 30 分钟，收窄后落空跳过——不会把「已开始 45 分钟」的档
 * 错当成催办对象。±2 分钟容忍触发器晚到若干秒~分钟的正常抖动。
 * 第 9 档（23:00 开始）在 23:15 提醒，当天即可完成，无需跨日回退。
 */
export function resolveReminderSlot(
  now: Date,
): (typeof DEBUG_SLOTS)[number] | null {
  const targetMinute =
    (beijingMinuteOfDay(now) + 24 * 60 - DEBUG_CONFIRM_REMIND_DELAY_MINUTES) %
    (24 * 60);
  return (
    DEBUG_SLOTS.find((slot) => {
      const start = DEBUG_SLOT_MINUTES[slot.index].start;
      const distance = Math.min(
        Math.abs(targetMinute - start),
        24 * 60 - Math.abs(targetMinute - start),
      );
      return distance <= DEBUG_CONFIRM_REMIND_MATCH_TOLERANCE_MINUTES;
    }) ?? null
  );
}

function beijingMinuteOfDay(now: Date): number {
  const shifted = new Date(now.getTime() + 8 * 3600000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function formatBeijingClock(now: Date): string {
  const minute = beijingMinuteOfDay(now);
  const hour = Math.floor(minute / 60);
  return `${String(hour).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}
