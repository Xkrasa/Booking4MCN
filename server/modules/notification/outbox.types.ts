/**
 * 通知 Outbox 领域类型
 *
 * 说明：`notification_outbox` 表由平台数据模型（DDL）创建，schema.ts 为自动生成不可手改。
 * 存储实现直接基于 drizzle（见 outbox.service.ts）。
 */

export type OutboxStatus = 'pending' | 'sent' | 'failed' | 'dead_letter';

/** outbox 消息主题唯一合法值域（新增 topic 需同步 FeishuOutboxDispatcher 的 switch 分支） */
export type OutboxTopic = 'feishu.appointment_status' | 'feishu.openapi_text';

export interface NotificationOutbox {
  id: string;
  /** 消息主题（入队侧受 OutboxTopic 约束；DB 读出为宽 string） */
  topic: string;
  /** 投递载荷（jsonb 读出为已反序列化的对象/字符串） */
  payload: unknown;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  /** 下次重试时间（UTC 毫秒时间戳） */
  nextAttemptAt: number;
  /** 幂等键：同一业务事件重复入队只投递一次 */
  idempotencyKey: string;
  /** 关联预约 ID（可选，便于按预约检索） */
  relatedBookingId?: string;
  createdAt: number;
  sentAt?: number;
  errorMessage?: string;
}

/** 投递器：把一条 outbox 消息真正发出去（飞书通知/Webhook 等） */
export interface OutboxDispatcher {
  (message: NotificationOutbox): Promise<void>;
}

/**
 * Open API 直发文本载荷（topic = 'feishu.openapi_text'）：
 * 接收人必须是本应用视角 open_id（插件通道的数字 user_id 在此通道不合法）。
 */
export interface OpenApiTextPayload {
  receiver_open_ids: string[];
  text: string;
}

/**
 * 不可重试的投递错误（如飞书 99992361「open_id cross app」）。
 *
 * 这类失败源于收件人 ID 与本应用不匹配等数据配置问题，重试不会自愈：
 * 抛出它让 outbox 直接进入 dead_letter，而不是耗尽 maxAttempts 制造死信噪音。
 */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDeliveryError';
  }
}
