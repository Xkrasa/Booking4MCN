import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { sql } from 'drizzle-orm';
import {
  NotificationOutbox,
  OpenApiTextPayload,
  OutboxDispatcher,
  OutboxTopic,
  PermanentDeliveryError,
} from './outbox.types';
import { computeRetryBackoff } from './outbox-rate-limit';
import { redactText } from '@server/common/redaction';

/** notification_outbox 原始行 */
interface OutboxRow {
  id: string;
  topic: string;
  payload: string;
  status: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date | null;
  idempotency_key: string;
  related_booking_id: string | null;
  created_at: Date;
  sent_at: Date | null;
  error_message: string | null;
}

function parseTimestamp(v: unknown): number {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function toOutbox(row: OutboxRow): NotificationOutbox {
  return {
    id: row.id,
    topic: row.topic,
    payload: row.payload,
    status: row.status as NotificationOutbox['status'],
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    nextAttemptAt: parseTimestamp(row.next_attempt_at),
    idempotencyKey: row.idempotency_key,
    relatedBookingId: row.related_booking_id ?? undefined,
    createdAt: parseTimestamp(row.created_at),
    sentAt: row.sent_at ? parseTimestamp(row.sent_at) : undefined,
    errorMessage: row.error_message ?? undefined,
  };
}

export interface EnqueueOptions {
  idempotencyKey?: string;
  relatedBookingId?: string;
  maxAttempts?: number;
  /** 首次投递延迟（毫秒），默认立即 */
  delayMs?: number;
}

export interface EnqueueResult {
  /** 是否真的插入（幂等键命中 ON CONFLICT DO NOTHING 时为 false） */
  inserted: boolean;
  /** 入队失败的原始错误（executor 事务路径直接抛出，不在此字段） */
  error?: unknown;
  /** 入队成功的消息（inserted=false 时缺省） */
  message?: NotificationOutbox;
}

@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(@Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase) {}

  /** 写入一条待投递消息（幂等去重：同 idempotencyKey 不重复入队） */
  async enqueue(
    topic: OutboxTopic,
    payload: unknown,
    opts: EnqueueOptions = {},
    executor?: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ): Promise<EnqueueResult> {
    const idempotencyKey = opts.idempotencyKey ?? `${topic}:${randomUUID()}`;
    const id = randomUUID();
    const now = Date.now();
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const maxAttempts = opts.maxAttempts ?? 5;
    const nextAttemptAt = now + (opts.delayMs ?? 0);

    const client = executor ?? this.db;
    const message: NotificationOutbox = {
      id,
      topic,
      payload: payloadStr,
      status: 'pending',
      attempts: 0,
      maxAttempts,
      nextAttemptAt,
      idempotencyKey,
      relatedBookingId: opts.relatedBookingId,
      createdAt: now,
    };
    try {
      const insertedRows = (await client.execute(sql`
        INSERT INTO notification_outbox
          (id, topic, payload, status, attempts, max_attempts, next_attempt_at,
           idempotency_key, related_booking_id, created_at)
        VALUES (${id}, ${topic}, ${payloadStr}::jsonb, 'pending', 0, ${maxAttempts},
                to_timestamp(${nextAttemptAt} / 1000.0), ${idempotencyKey},
                ${opts.relatedBookingId ?? null}, now())
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id
      `)) as unknown as Array<{ id: string }>;
      if (insertedRows.length === 0) {
        this.logger.warn(
          `outbox 幂等跳过（同 idempotencyKey 已存在）：topic=${topic} idempotencyKey=${idempotencyKey}`,
        );
        return { inserted: false };
      }
      this.logger.log(`outbox 入队：${topic} (${id})`);
      return { inserted: true, message };
    } catch (err) {
      const errStack = redactText(err instanceof Error ? err.stack ?? err.message : String(err));
      this.logger.error(
        `outbox 入队异常（消息可能丢失）：topic=${topic} messageId=${id}`,
        errStack,
      );
      if (executor) {
        throw err;
      }
      return { inserted: false, error: err };
    }
  }

  /**
   * 飞书 Open API 直发文本的**唯一入口**（topic = 'feishu.openapi_text'）。
   *
   * 固定载荷形状 `{ receiver_open_ids, text }` 集中在这里，避免同一形状在多个模块各写一遍 ——
   * 改幂等键语义或载荷字段时不会漏掉调用点。
   *
   * 两处**有意**留在调用方：
   * - **收件人解析**（姓名 → open_id）：本 topic 的调用方不全是"通知某个运营"，
   *   例如系统告警的收件人另有来源；把解析塞进来会让入口承担它不该知道的身份语义。
   * - **幂等键**：各处的业务事件不同（预约维度 / 档期维度），入口不得自作主张生成。
   *
   * 注：`error-digest`（系统告警、收件人语义不同）与直播域（另一议题）仍直接调 `enqueue`，
   * 两处登记在案、未纳入本次迁移，将来统一扫描时认领。
   */
  async enqueueText(
    receiverOpenIds: string[],
    text: string,
    opts: { idempotencyKey: string; relatedBookingId?: string },
  ): Promise<EnqueueResult> {
    const payload: OpenApiTextPayload = {
      receiver_open_ids: receiverOpenIds,
      text,
    };
    return this.enqueue('feishu.openapi_text', payload, {
      idempotencyKey: opts.idempotencyKey,
      relatedBookingId: opts.relatedBookingId,
    });
  }

  /** 本进程的 worker 标识：结算时用于 CAS，防止过期租约的旧 worker 覆盖新 worker 的结果 */
  private readonly workerId = `outbox-${randomUUID().slice(0, 8)}`;

  /** 认领租约（秒）。超过它仍处于 processing 的行视为原 worker 已崩溃，可被重新认领 */
  static readonly LEASE_SECONDS = 120;

  /**
   * 处理到期待投递的消息：**先原子认领，再投递，最后按认领者 CAS 结算**。
   *
   * 为什么不能"先 SELECT 再逐条 UPDATE"：多实例下两个 worker 会读到同一批行、
   * 各投一次。认领语句用 `FOR UPDATE SKIP LOCKED` 把"谁处理这一行"在数据库里定下来，
   * 再用 `locked_by` 做结算 CAS——过期租约的旧 worker 即使投递完成也写不回状态。
   *
   * 语义仍是 **at-least-once**：投递成功后、结算前崩溃会重投（租约到期后由别的实例
   * 接手）；下游必须幂等。这一点是租约模型的固有代价，不试图消除。
   */
  async processDue(dispatcher: OutboxDispatcher, limit = 20): Promise<number> {
    const now = Date.now();
    let rows: OutboxRow[] = [];
    try {
      rows = (await this.db.execute(sql`
        WITH batch AS (
          SELECT id FROM notification_outbox
          WHERE (
            status IN ('pending', 'failed')
            OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until < now())
          )
            AND next_attempt_at <= to_timestamp(${now} / 1000.0)
          ORDER BY next_attempt_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE notification_outbox o
        SET status = 'processing',
            locked_by = ${this.workerId},
            lease_until = now() + make_interval(secs => ${OutboxService.LEASE_SECONDS})
        FROM batch
        WHERE o.id = batch.id
        RETURNING o.*
      `)) as unknown as OutboxRow[];
    } catch (err) {
      this.logger.debug(`outbox 认领异常（表可能未初始化）：${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }

    let processed = 0;
    for (const row of rows) {
      const message = toOutbox(row);
      try {
        await dispatcher(message);
        const settled = await this.settle(
          // RETURNING 不是装饰：postgres.js 对不带 RETURNING 的 UPDATE 返回空数组
          // （受影响行数在 Result.count 上），靠 rows.length 判成功会永远判失败，
          // 行卡在 processing → 租约到期反复重投。三处结算都必须带。
          sql`UPDATE notification_outbox
              SET status = 'sent', sent_at = now(), error_message = NULL,
                  locked_by = NULL, lease_until = NULL
              WHERE id = ${message.id}
                AND locked_by = ${this.workerId}
                AND status = 'processing'
              RETURNING id`,
          message.id,
        );
        if (settled) {
          this.logger.log(`outbox 投递成功：${message.topic} (${message.id})`);
        }
      } catch (err) {
        const errorMessage = redactText(err instanceof Error ? err.message : String(err)).slice(0, 500);
        // 不可重试错误（如飞书 99992361 open_id 跨应用）直接进死信，不再消耗重试次数
        const permanent = err instanceof PermanentDeliveryError;
        const nextAttempts = message.attempts + 1;
        // 失败分支的结算自身也要兜底（票 16）：结算一旦失败，attempts/next_attempt_at
        // 不变 → 下一轮（15s 后）立即重取同一批，退化为无退避的快速重试循环。
        try {
          if (permanent || nextAttempts >= message.maxAttempts) {
            const settled = await this.settle(
              sql`UPDATE notification_outbox
                  SET status = 'dead_letter', error_message = ${errorMessage},
                      locked_by = NULL, lease_until = NULL
                  WHERE id = ${message.id}
                    AND locked_by = ${this.workerId}
                    AND status = 'processing'
                  RETURNING id`,
              message.id,
            );
            if (settled) {
              const prefix = permanent ? 'outbox 进入死信（不可重试）：' : 'outbox 进入死信：';
              this.logger.error(`${prefix}${message.topic} (${message.id}) ${errorMessage}`);
            }
          } else {
            // 常规按 2^attempts*30s 退避；限流失败抬到 5 分钟起，避免 5 次机会在几分钟内耗尽
            const backoffMs = computeRetryBackoff(nextAttempts, err);
            const settled = await this.settle(
              sql`UPDATE notification_outbox
                  SET status = 'failed', attempts = ${nextAttempts},
                      error_message = ${errorMessage},
                      next_attempt_at = to_timestamp(${Date.now() + backoffMs} / 1000.0),
                      locked_by = NULL, lease_until = NULL
                  WHERE id = ${message.id}
                    AND locked_by = ${this.workerId}
                    AND status = 'processing'
                  RETURNING id`,
              message.id,
            );
            if (settled) {
              this.logger.warn(
                `outbox 投递失败（第${nextAttempts}次，${backoffMs}ms 后重试）：${message.topic} (${message.id}) ${errorMessage}`,
              );
            }
          }
        } catch (updateErr) {
          this.logger.error(
            `outbox 状态更新失败（保留原 next_attempt_at）：${message.topic} (${message.id}) ${
              updateErr instanceof Error ? redactText(updateErr.message) : redactText(String(updateErr))
            }`,
          );
        }
      }
      processed++;
    }
    return processed;
  }

  /**
   * CAS 结算：只有仍持有该行租约的 worker 才写得进去。
   * 返回 false 表示租约已被回收（另一实例接管），本次结果作废、不覆盖他人状态。
   */
  private async settle(query: ReturnType<typeof sql>, messageId: string): Promise<boolean> {
    const affected = (await this.db.execute(query)) as unknown as unknown[];
    const rows = Array.isArray(affected) ? affected : [];
    if (rows.length === 0) {
      this.logger.warn(
        `outbox 结算跳过：租约已失效或已被接管（${messageId}）`,
      );
      return false;
    }
    return true;
  }

  /** 管理端：最近投递记录 */
  async listRecent(limit = 50): Promise<NotificationOutbox[]> {
    const rows = (await this.db.execute(sql`
      SELECT * FROM notification_outbox
      ORDER BY created_at DESC
      LIMIT ${Math.min(Math.max(limit, 1), 200)}
    `)) as unknown as OutboxRow[];
    return rows.map(toOutbox);
  }
}
