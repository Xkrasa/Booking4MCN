import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ADMIN_NOTIFY_OPEN_IDS } from '@server/common/admin-ids';
import { SendFeishuMessageHelper } from '@server/plugins/send-feishu-message/send-feishu-message.helper';
import { FeishuSheetService } from '@server/modules/feishu-sheet/feishu-sheet.service';
import type { SendFeishuMessageForAppointmentStatusChangeOneInput } from '@shared/plugin-types';
import { OutboxWorker } from './outbox.worker';
import { FeishuSendThrottle } from './feishu-send-throttle';
import { OutboxService } from './outbox.service';
import { PermanentDeliveryError } from './outbox.types';
import type { NotificationOutbox, OpenApiTextPayload } from './outbox.types';

/** outbox 消息载荷（与 makeup-booking / admin-schedule / live-booking 入队时的 payload 结构一致） */
interface AppointmentStatusPayload extends SendFeishuMessageForAppointmentStatusChangeOneInput {}

/** 永久失败的识别标记（小写比较）：99992361 = open_id 跨应用，属数据配置错误，重试无意义 */
const PERMANENT_ERROR_MARKERS = ['99992361', 'open_id cross', 'open_id cros'];

/** 不可恢复的飞书投递错误（收件人 open_id 不属于本应用等）；命中则不进重试，直接进死信 */
export function isPermanentFeishuDeliveryError(errorText: string): boolean {
  if (!errorText) return false;
  const text = errorText.toLowerCase();
  return PERMANENT_ERROR_MARKERS.some((marker) => text.includes(marker));
}

/**
 * 飞书 Outbox 投递器：把 OutboxWorker 轮询到的消息真正发给飞书。
 * 按 topic 分发（双通道，接收人格式不可混用）：
 *  - feishu.appointment_status → 预约状态变更通知适配器（receiver_users 为内部人员 user_id）
 *  - feishu.openapi_text       → 飞书 Open API 直发文本（receiver_open_ids 必须是本应用视角 open_id）
 *  - 发送返回失败或抛异常 → 向 outbox 抛错，走指数退避重试，超限进死信（可见）
 *  - 不可恢复错误（open_id 跨应用等）→ 先给管理员入队一条兜底消息，再抛 PermanentDeliveryError
 *    让 outbox 直接进死信，不消耗重试次数
 *  - 其它 topic → 记日志跳过（标记 sent），避免未知主题反复重试
 */
@Injectable()
export class FeishuOutboxDispatcher implements OnModuleInit {
  private readonly logger = new Logger(FeishuOutboxDispatcher.name);
  /** 同一接收人相邻两条消息至少间隔 300ms，避免批量通知撞飞书 5 QPS 限频 */
  private readonly throttle = new FeishuSendThrottle();

  constructor(
    private readonly worker: OutboxWorker,
    private readonly feishuHelper: SendFeishuMessageHelper,
    private readonly feishuSheet: FeishuSheetService,
    /** 兜底入队用；仅永久错误时会写入一条管理员消息，不参与 worker 初始化顺序 */
    private readonly outboxService: OutboxService,
  ) {}

  onModuleInit(): void {
    this.worker.setDispatcher(this.dispatch.bind(this));
    this.logger.log(
      'OutboxWorker 已接入飞书投递器（feishu.appointment_status / feishu.openapi_text）',
    );
  }

  private parsePayload(message: NotificationOutbox): unknown {
    // jsonb 列经 pg 驱动读出时已反序列化为对象；仅当历史上存成字符串时才需要 parse
    const raw = message.payload;
    if (raw !== null && typeof raw === 'object') {
      return raw;
    }
    if (typeof raw === 'string' && raw.length > 0) {
      try {
        return JSON.parse(raw);
      } catch (err) {
        // 载荷损坏无法投递：抛错进重试/死信，错误信息带上解析原因便于排查
        throw new Error(
          `outbox 载荷解析失败 (${message.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    throw new Error(`outbox 载荷为空 (${message.id})`);
  }

  private async dispatch(message: NotificationOutbox): Promise<void> {
    const payload = this.parsePayload(message);
    switch (message.topic) {
      case 'feishu.appointment_status':
        return this.sendAppointmentStatus(message.id, payload as AppointmentStatusPayload);
      case 'feishu.openapi_text':
        return this.sendOpenApiText(message.id, payload as OpenApiTextPayload);
      default:
        this.logger.warn(`[outbox] 未知 topic，跳过投递：${message.topic} (${message.id})`);
    }
  }

  /** 状态变更通知通道（receiver_users = 内部人员 user_id） */
  private async sendAppointmentStatus(
    messageId: string,
    payload: AppointmentStatusPayload,
  ): Promise<void> {
    const receivers = Array.isArray(payload.receiver_users)
      ? payload.receiver_users
      : [];
    await this.throttle.waitTurn(receivers);
    const ok = await this.feishuHelper.sendNotification({
      appointment_id: payload.appointment_id,
      old_status: payload.old_status,
      new_status: payload.new_status,
      receiver_users: receivers,
      ...(payload.streamer_nickname !== undefined && {
        streamer_nickname: payload.streamer_nickname,
      }),
      ...(payload.streamer_sph_id !== undefined && {
        streamer_sph_id: payload.streamer_sph_id,
      }),
    });
    if (!ok) {
      // 返回失败按投递失败处理：outbox 标记 failed 并按指数退避重试
      throw new Error(
        `飞书消息发送返回失败 (${messageId} ${payload.appointment_id ?? ''})`,
      );
    }
  }

  /** Open API 通道：纯文本直发（receiver_open_ids = 本应用视角 open_id） */
  private async sendOpenApiText(
    messageId: string,
    payload: OpenApiTextPayload,
  ): Promise<void> {
    const openIds = Array.isArray(payload.receiver_open_ids)
      ? payload.receiver_open_ids
      : [];
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (openIds.length === 0 || !text) {
      throw new Error(`outbox 载荷缺少接收人或文本 (${messageId})`);
    }
    await this.throttle.waitTurn(openIds);
    // 逐个发送；当前消息均为单接收人入队。注意：若未来多接收人同消息部分失败重试，
    // 已成功接收人会重复收到，届时需按接收人拆分入队
    const failures = await this.feishuSheet.sendTextMessagesToUsers(openIds, text);
    if (failures.length > 0) {
      const safeCodes = [...new Set(failures.map((failure) => failure.error.match(/\b\d{5,}\b/)?.[0]).filter((code): code is string => Boolean(code)))];
      const permanent = failures.some((failure) => isPermanentFeishuDeliveryError(failure.error));
      const detail = `飞书 Open API 文本发送失败 (message=${messageId})：${failures.length} 个收件人失败${safeCodes.length ? ` codes=${safeCodes.join(',')}` : ''}`;
      if (!permanent) {
        throw new Error(detail);
      }
      // 不可恢复：转投管理员人工跟进，再抛永久错误让 outbox 直接进死信
      await this.enqueueAdminFallback(messageId);
      throw new PermanentDeliveryError(detail);
    }
  }

  /** 永久失败时给管理员留一条人工兜底消息（幂等键固定后缀，重复失败只入队一次） */
  private async enqueueAdminFallback(messageId: string): Promise<void> {
    if (ADMIN_NOTIFY_OPEN_IDS.length === 0) {
      this.logger.warn(`outbox 无管理员兜底收件人，跳过兜底入队：(${messageId})`);
      return;
    }
    const fallbackText = `[投递失败] 追踪 ${messageId}：收件人 open_id 不属于本应用，请按追踪 ID 查看原通知并人工转告`;
    try {
      const result = await this.outboxService.enqueueText(ADMIN_NOTIFY_OPEN_IDS, fallbackText, {
        idempotencyKey: `${messageId}:admin_fallback`,
      });
      if (!result.inserted) {
        this.logger.warn(`outbox 管理员兜底已存在，跳过入队：(${messageId})`);
      }
    } catch (err) {
      this.logger.error(
        `outbox 管理员兜底入队失败：(${messageId}) ${err instanceof Error ? err.message : String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }
}
