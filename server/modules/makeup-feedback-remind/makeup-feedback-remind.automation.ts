import { Inject, Logger } from '@nestjs/common';
import {
  Automation,
  BindTrigger,
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { makeupBooking } from '@server/database/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getAppPublicUrl } from '@server/common/app-url';
import { parseJsonStringMapEnv } from '@server/common/env-parse';
import { FeishuSheetService } from '@server/modules/feishu-sheet/feishu-sheet.service';
import { summarizeFeishuFailures } from '@server/modules/feishu-sheet/feishu-error-detail';
import { resolveOperatorOpenId } from '@server/common/operator-notify';
import { ACTIVE_MAKEUP_BOOKING_STATUSES } from '@shared/booking-status';
import { getBeijingDateStr } from '@shared/booking-window';
import { getMakeupSlotName } from '@shared/makeup-booking';

/**
 * 妆造反馈图片提醒自动化
 *
 * 规则：妆造档位结束后约 15 分钟，提醒该档位的预约运营与化妆师上传反馈图片。
 * 推送时间（北京时间，档位整体后移后 2026-10-28 起）：
 *   - 第1档 13:00-14:30  → 14:45
 *   - 第2档 14:40-16:10  → 16:25
 *   - 第3档 16:20-17:50  → 18:05
 *   - 第4档 18:30-20:00  → 20:15
 *   - 第5档 20:10-21:40  → 21:55
 *
 * ⚠️ 平台侧 cron 触发器（Asia/Shanghai）**不在本仓**，改档位后必须在平台上同步改：
 *   makeup_feedback_remind_slot_1  →  45 14 * * *
 *   makeup_feedback_remind_slot_2  →  25 16 * * *
 *   makeup_feedback_remind_slot_3  →  5  18 * * *
 *   makeup_feedback_remind_slot_4  →  15 20 * * *
 *   makeup_feedback_remind_slot_5  →  55 21 * * *
 *
 * 接收人：预约运营（operator_name）与化妆师（artist_name），按姓名映射 open_id。
 * ⚠️ open_id 必须是「自建应用视角」的（用本应用 token 调
 *    contact/v3/users/batch_get_id 按邮箱兑换），其它应用查到的 open_id 会报
 *    99992361 open_id cross app。
 */
@Automation()
export class MakeupFeedbackRemindAutomationService {
  private readonly logger = new Logger(MakeupFeedbackRemindAutomationService.name);

  /**
   * 妆造师 → 自建应用视角 open_id（batch_get_id 按邮箱兑换实测）。
   *
   * 运营收件人**不在这里**：名单一律走 `server/common/operator-notify.ts` 的
   * `resolveOperatorOpenId`（唯一来源）。本文件曾自带一份 16 人名单，与公共名单
   * 漂移后缺了韩雪/杨帆/朱琳/秦岚，这些运营的档位提醒被“未配置 open_id”
   * 静默跳过（2026-11-09 韩雪那档即此）。
   */
  /**
   * 妆造师/工位 → 自建应用视角 open_id（通过 ARTIST_OPEN_ID_MAP_JSON 环境变量配置）。
   * 数据库里 artist_name 存的是工位名。
   */
  private readonly ARTIST_OPEN_ID_MAP: Record<string, string> =
    parseJsonStringMapEnv(process.env.ARTIST_OPEN_ID_MAP_JSON);

  /** 应用链接：飞书会自动识别为可点击链接 */
  private get APP_URL(): string {
    return getAppPublicUrl();
  }

  private readonly MESSAGE_TEMPLATE = (slotName: string) =>
    `您好，今日【${slotName}】妆造已完成，请及时上传反馈图片（妆造效果图/上镜图）。\n直播间预约系统：${this.APP_URL}`;

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly feishuSheetService: FeishuSheetService,
  ) {}

  /**
   * 通用执行逻辑：按档位查询当日预约并提醒运营与化妆师。
   *
   * 触发器入口兜底（验收票 10）：此前本方法无整体 catch，而
   * `sendTextMessagesToUsers` 的 `getAccessToken` 在逐人 try 之外——token/db
   * 任何一步失败都会让 handler reject，该档提醒**静默丢失**（不进
   * error-digest、不进日报，下一次要等一周/一天后）。现在失败统一落
   * `runtime_error_log`（与 outbox 死信同表同幂等语义，由每日日报带出）；
   * 打点自身失败只记日志，绝不外抛。
   */
  private async remindForSlot(slotIndex: number, slotName: string) {
    try {
      await this.remindForSlotInner(slotIndex, slotName);
    } catch (e) {
      const message = (e as Error)?.message || String(e);
      this.logger.error(`[妆造反馈提醒] 第${slotIndex}档执行失败：${message}`);
      await this.recordRuntimeError(
        `makeup_feedback_remind:${getBeijingDateStr()}:${slotIndex}`,
        `妆造反馈提醒第${slotIndex}档失败：${message}`,
      );
    }
  }

  /**
   * 失败落到 runtime_error_log，供每日错误日报带出。
   *
   * 部分收件人发送失败原先只打 WARN，线上日志没人看，等于漏发无人知晓
   * （2026-11-07 妆造师A 四档全部 400 失败即如此）。打点自身失败只记日志、不外抛。
   */
  private async recordRuntimeError(fingerprint: string, message: string) {
    try {
      await this.db.execute(sql`
        INSERT INTO runtime_error_log (fingerprint, source, message)
        VALUES (${fingerprint.slice(0, 200)}, 'automation', ${message.slice(0, 1000)})
        ON CONFLICT (fingerprint) DO UPDATE SET
          occurrence_count = runtime_error_log.occurrence_count + 1,
          last_seen_at = now()
      `);
    } catch (logErr) {
      this.logger.error(
        `[妆造反馈提醒] 失败打点写入失败：${(logErr as Error)?.message}`,
      );
    }
  }

  private async remindForSlotInner(slotIndex: number, slotName: string) {
    // 北京时间当日。刻意复用共享实现而不是本地再写一份：
    // 本地版本曾把宿主机时区偏移算两遍（fd5e19f 修复）；共享实现是「UTC 毫秒 + 8 小时后取 UTC 字段」，
    // 只用 UTC 取字段，因此宿主时区如何都算出同一天，且没有第二份实现可供再次写错。
    // 注意：本机（Windows，恒 UTC+8）不响应运行时的 process.env.TZ，故单测**证不出**时区无关性，
    // 详见 2026-09-15 妆造反馈提醒日期偏移修复（commit fd5e19f / shared/beijing.ts 的 getBeijingDateStr）。
    const today = getBeijingDateStr();
    this.logger.log(`[妆造反馈提醒] ${today} 第${slotIndex}档检查开始`);

    const bookings = await this.db
      .select({
        id: makeupBooking.id,
        operatorName: makeupBooking.operatorName,
        artistName: makeupBooking.artistName,
      })
      .from(makeupBooking)
      .where(
        and(
          eq(makeupBooking.bookingDate, today),
          eq(makeupBooking.slotIndex, slotIndex),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
        ),
      );

    if (bookings.length === 0) {
      this.logger.log(`[妆造反馈提醒] ${today} 第${slotIndex}档无预约，跳过`);
      return;
    }

    // 姓名只用于运行时收件人映射；日志和持久化日报不得携带个人身份。
    const recipients = new Set<string>();
    for (const b of bookings) {
      const operatorOpenId = b.operatorName
        ? resolveOperatorOpenId(b.operatorName)
        : undefined;
      if (operatorOpenId && b.operatorName) {
        recipients.add(operatorOpenId);
      } else if (b.operatorName) {
        this.logger.warn('[妆造反馈提醒] 有运营未配置 open_id，跳过该收件人');
      }
      if (b.artistName && this.ARTIST_OPEN_ID_MAP[b.artistName]) {
        recipients.add(this.ARTIST_OPEN_ID_MAP[b.artistName]);
      } else if (b.artistName) {
        this.logger.warn('[妆造反馈提醒] 有妆造工位未配置 open_id，跳过该收件人');
      }
    }

    if (recipients.size === 0) {
      this.logger.warn(`[妆造反馈提醒] ${today} 第${slotIndex}档无有效收件人`);
      return;
    }

    const text = this.MESSAGE_TEMPLATE(slotName);
    const failures = await this.feishuSheetService.sendTextMessagesToUsers(
      [...recipients],
      text,
    );

    if (failures.length > 0) {
      this.logger.warn(
        `[妆造反馈提醒] ${today} 第${slotIndex}档部分发送失败：${failures.length}/${recipients.size} 人，错误码 ${summarizeFeishuFailures(failures)}`,
      );
      await this.recordRuntimeError(
        `makeup_feedback_remind_send:${today}:${slotIndex}`,
        `妆造反馈提醒第${slotIndex}档 ${failures.length} 人发送失败：${summarizeFeishuFailures(failures)}`,
      );
    } else {
      this.logger.log(
        `[妆造反馈提醒] ${today} 第${slotIndex}档提醒完成：${recipients.size} 人`,
      );
    }
  }

  // 档位文案统一从共享常量派生，避免改档位时这里漏改
  @BindTrigger('makeup_feedback_remind_slot_1')
  async remindSlot1() {
    await this.remindForSlot(1, getMakeupSlotName(1));
  }

  @BindTrigger('makeup_feedback_remind_slot_2')
  async remindSlot2() {
    await this.remindForSlot(2, getMakeupSlotName(2));
  }

  @BindTrigger('makeup_feedback_remind_slot_3')
  async remindSlot3() {
    await this.remindForSlot(3, getMakeupSlotName(3));
  }

  @BindTrigger('makeup_feedback_remind_slot_4')
  async remindSlot4() {
    await this.remindForSlot(4, getMakeupSlotName(4));
  }

  @BindTrigger('makeup_feedback_remind_slot_5')
  async remindSlot5() {
    await this.remindForSlot(5, getMakeupSlotName(5));
  }
}
