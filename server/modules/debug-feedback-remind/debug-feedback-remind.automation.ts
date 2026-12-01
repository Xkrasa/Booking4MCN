import { Inject, Logger, type OnModuleInit } from '@nestjs/common';
import { getAppPublicUrl } from '@server/common/app-url';
import {
  Automation,
  BindTrigger,
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { debugBooking } from '@server/database/schema';
import { ACTIVE_DEBUG_BOOKING_STATUSES } from '@shared/booking-status';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  DEBUG_FEEDBACK_REMIND_DELAY_MINUTES,
  DEBUG_LAST_SLOT_INDEX,
  DEBUG_SLOTS,
} from '@shared/debug-booking';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { resolveOperatorOpenId } from '@server/common/operator-notify';

/**
 * 调试反馈提醒自动化。
 *
 * 规则：调试档期结束后 **15 分钟**，提醒该档期的预约运营上传调试反馈。
 *
 * 推送时间（北京时间，每档结束 + 15 分钟）：
 *   第1档 15:00-16:00 → 16:15     第6档 20:00-21:00 → 21:15
 *   第2档 16:00-17:00 → 17:15     第7档 21:00-22:00 → 22:15
 *   第3档 17:00-18:00 → 18:15     第8档 22:00-23:00 → 23:15
 *   第4档 18:00-19:00 → 19:15     第9档 23:00-24:00 → **次日 00:15**（查询日期回退一天）
 *   第5档 19:00-20:00 → 20:15
 *
 * ⚠️ **平台侧必须创建这 9 个 cron 触发器**（Asia/Shanghai），代码里只有同名绑定，
 *    触发器不存在则功能**静默失效**（不报错、不提醒）。启动时会打印清单。
 *
 * 两个刻意的取向：
 * 1. **无条件提醒**：只要该档期存在非终态预约就发，**不看**调试师是否已确认、也不看反馈是否已传。
 *    提醒的目的是"别让运营忘了传"，宁可多发不可漏发；而"是否真有反馈义务"由「已调试」这个事实
 *    在义务侧（反馈挂起）严格把关，不靠提醒来控制。
 * 2. **走出箱，而不是像妆造提醒那样直连发送**：出箱自带幂等键与重试退避，
 *    也把飞书 HTTP 从本 handler 里挪走——因此这里不存在既有自动化担心的 dispatch 超时问题。
 */
@Automation()
export class DebugFeedbackRemindAutomationService implements OnModuleInit {
  private readonly logger = new Logger(DebugFeedbackRemindAutomationService.name);

  /** 应用链接：飞书会自动识别为可点击链接 */
  private get APP_URL(): string {
    return getAppPublicUrl();
  }

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly outboxService: OutboxService,
  ) {}

  /**
   * 启动自检：把"需要平台侧创建"的触发器清单打到日志。
   * 触发器缺失时功能既不报错也不生效，只靠人工记忆太脆弱。
   *
   * 调试师名册的占位名自检已随名册入库一并移除：名册现在由 `staff` / `staff_role`
   * 承载，占位名这个概念不再存在（管理员在页面上维护真实姓名）。
   */
  onModuleInit(): void {
    this.logger.log(
      `[调试反馈提醒] 需在平台侧创建的触发器：${this.triggerNames().join(', ')}`,
    );
  }

  /** 9 个触发器的绑定名（同时用于启动自检与文档） */
  triggerNames(): string[] {
    return DEBUG_SLOTS.map((slot) => this.triggerName(slot.index));
  }

  private triggerName(slotIndex: number): string {
    return `debug_feedback_remind_slot_${slotIndex}`;
  }

  /**
   * 某档位的提醒（公开方法，供触发器与单测直接调用）。
   * 返回实际入队的条数，便于日志与断言。
   *
   * 触发器入口兜底（对齐妆造提醒验收票 10 的模式）：任何一步失败都不得让 handler
   * reject——平台触发器直接报错、该档提醒静默丢失且不进 error-digest；失败统一落
   * runtime_error_log（与 outbox 死信同表，由每日日报带出），打点自身失败只记日志。
   */
  async remindForSlot(slotIndex: number): Promise<number> {
    try {
      return await this.remindForSlotInner(slotIndex);
    } catch (e) {
      const message = (e as Error)?.message || String(e);
      this.logger.error(`[调试反馈提醒] 第${slotIndex}档执行失败：${message}`);
      try {
        const fingerprint = `debug_feedback_remind:${getBeijingDateStr()}:${slotIndex}`.slice(0, 200);
        await this.db.execute(sql`
          INSERT INTO runtime_error_log (fingerprint, source, message)
          VALUES (${fingerprint}, 'automation', ${`调试反馈提醒第${slotIndex}档失败：${message}`.slice(0, 1000)})
          ON CONFLICT (fingerprint) DO UPDATE SET
            occurrence_count = runtime_error_log.occurrence_count + 1
        `);
      } catch (logErr) {
        this.logger.error(
          `[调试反馈提醒] 失败打点写入失败：${(logErr as Error)?.message}`,
        );
      }
      return 0;
    }
  }

  private async remindForSlotInner(slotIndex: number): Promise<number> {
    const slot = DEBUG_SLOTS.find((item) => item.index === slotIndex);
    if (!slot) {
      this.logger.warn(`[调试反馈提醒] 无效档位 ${slotIndex}，跳过`);
      return 0;
    }

    // 第 9 档结束于次日 00:00，提醒落在次日凌晨 → 查询日期回退一天
    const bookingDate = this.bookingDateFor(slotIndex);

    const rows = await this.db
      .select({
        id: debugBooking.id,
        streamerNickname: debugBooking.streamerNickname,
        operatorName: debugBooking.operatorName,
      })
      .from(debugBooking)
      .where(
        and(
          eq(debugBooking.bookingDate, bookingDate),
          eq(debugBooking.slotIndex, slotIndex),
          inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
        ),
      );

    if (rows.length === 0) {
      this.logger.log(
        `[调试反馈提醒] ${bookingDate} ${slot.name} 无预约，跳过`,
      );
      return 0;
    }

    let queued = 0;
    for (const row of rows) {
      // 收件人只有该档期的运营；调试师是产出方、不是反馈方，不抄送
      const openId = resolveOperatorOpenId(row.operatorName);
      if (!openId) {
        this.logger.warn('[调试反馈提醒] 有运营未配置 open_id，跳过该收件人');
        continue;
      }

      const text = [
        '请上传调试反馈：',
        `日期：${bookingDate}`,
        `档期：${slot.name}`,
        `主播：${row.streamerNickname}`,
        '请在该档期结束后 24 小时内上传调试后照片与评价。',
        `直播间预约系统：${this.APP_URL}`,
      ].join('\n');

      const res = await this.outboxService.enqueueText([openId], text, {
        // 按档期预约维度固定：重复触发（重跑、并发调度）不会重复打扰
        idempotencyKey: `debug_feedback_remind:${row.id}`,
        relatedBookingId: row.id,
      });
      // 出箱非事务路径永不抛错（失败以 {inserted:false, error} 返回）：
      // 不检查会把入队失败计入「已入队」，提醒静默丢失且日志说谎
      if (!res.inserted && res.error) {
        this.logger.error(
          `[调试反馈提醒] ${bookingDate} ${slot.name} 有提醒入队失败`,
        );
        continue;
      }
      queued += 1;
    }

    if (queued === 0) {
      this.logger.warn(
        `[调试反馈提醒] ${bookingDate} ${slot.name} 无有效收件人（共 ${rows.length} 条预约）`,
      );
    } else {
      this.logger.log(
        `[调试反馈提醒] ${bookingDate} ${slot.name} 已入队 ${queued} 条提醒`,
      );
    }
    return queued;
  }

  /**
   * 该档位提醒所对应的「档期所属日期」。
   * 只有第 9 档需要回退一天——它结束于次日 00:00，提醒在次日 00:15 触发。
   */
  private bookingDateFor(slotIndex: number, now = new Date()): string {
    const base =
      slotIndex === DEBUG_LAST_SLOT_INDEX
        ? new Date(now.getTime() - 86400000)
        : now;
    return getBeijingDateStr(base);
  }

  @BindTrigger('debug_feedback_remind_slot_1')
  async remindSlot1(): Promise<void> {
    await this.remindForSlot(1);
  }

  @BindTrigger('debug_feedback_remind_slot_2')
  async remindSlot2(): Promise<void> {
    await this.remindForSlot(2);
  }

  @BindTrigger('debug_feedback_remind_slot_3')
  async remindSlot3(): Promise<void> {
    await this.remindForSlot(3);
  }

  @BindTrigger('debug_feedback_remind_slot_4')
  async remindSlot4(): Promise<void> {
    await this.remindForSlot(4);
  }

  @BindTrigger('debug_feedback_remind_slot_5')
  async remindSlot5(): Promise<void> {
    await this.remindForSlot(5);
  }

  @BindTrigger('debug_feedback_remind_slot_6')
  async remindSlot6(): Promise<void> {
    await this.remindForSlot(6);
  }

  @BindTrigger('debug_feedback_remind_slot_7')
  async remindSlot7(): Promise<void> {
    await this.remindForSlot(7);
  }

  @BindTrigger('debug_feedback_remind_slot_8')
  async remindSlot8(): Promise<void> {
    await this.remindForSlot(8);
  }

  @BindTrigger('debug_feedback_remind_slot_9')
  async remindSlot9(): Promise<void> {
    await this.remindForSlot(DEBUG_LAST_SLOT_INDEX);
  }
}

/** 提醒时点说明（供文档与自检日志引用，集中一处免得两处口径分叉） */
export const DEBUG_FEEDBACK_REMIND_NOTE = `档期结束后 ${DEBUG_FEEDBACK_REMIND_DELAY_MINUTES} 分钟触发`;
