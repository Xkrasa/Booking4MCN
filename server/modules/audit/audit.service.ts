import { Injectable, Inject, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { sql } from 'drizzle-orm';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import type { AuditAction, AuditLog } from './audit.types';

export type { AuditAction, AuditLog };

export interface RecordAuditInput {
  bookingId: string;
  actorId: string;
  actorName?: string;
  action: AuditAction;
  beforeState?: unknown;
  afterState?: unknown;
  reason?: string;
  traceId?: string;
}

/** 能执行 SQL 的执行器：连接池或事务句柄（强制留痕走事务） */
export interface AuditExecutor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

export interface RecordAuditResult {
  /** 是否真的落库。false 表示已降级为系统日志 + 错误聚合 */
  persisted: boolean;
  log: AuditLog;
}

interface AuditRow {
  id: string;
  booking_id: string;
  actor_id: string;
  actor_name: string | null;
  action: AuditAction;
  before_state: unknown;
  after_state: unknown;
  reason: string | null;
  trace_id: string | null;
  created_at: Date | string | number;
}

function toAuditLog(row: AuditRow): AuditLog {
  return {
    id: row.id,
    bookingId: row.booking_id,
    actorId: row.actor_id,
    actorName: row.actor_name ?? undefined,
    action: row.action,
    beforeState: row.before_state ?? undefined,
    afterState: row.after_state ?? undefined,
    reason: row.reason ?? undefined,
    traceId: row.trace_id ?? undefined,
    createdAt: new Date(row.created_at).getTime(),
  };
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase) {}

  /**
   * 尽力而为地记录一条审计：表不存在或 SQL 异常时降级为系统日志 + 错误聚合，
   * **绝不中断核心业务**。
   *
   * 返回值带 `persisted`：调用方必须能区分「写成功了」与「降级了」——此前失败仍
   * 返回一条伪造的完整记录，导致「没有审计」与「审计坏了」在外部不可区分。
   *
   * 需要"留痕失败即业务失败"的场景请用 `recordRequired`。
   */
  async record(
    input: RecordAuditInput,
    executor?: AuditExecutor,
  ): Promise<RecordAuditResult> {
    const log = this.buildLog(input);
    try {
      await this.insert(input, log.id, executor ?? this.db);
      this.logger.log(this.summary(input));
      return { persisted: true, log };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `审计写入失败（已降级，业务继续）：${input.action} booking=${input.bookingId} ${reason}`,
      );
      await this.reportFailure(input, reason);
      return { persisted: false, log };
    }
  }

  /**
   * 强制留痕：写失败直接抛出，由调用方事务回滚。
   *
   * 与 `record` 的区别不是"更严格"，而是**语义不同**：强制留痕的动作（取消、
   * 强删、改判）如果没留下记录，事后无法证明这次操作发生过。返回 `{persisted:false}`
   * 而让调用方自己 if 判断，等于把这条保证降级为"调用方记得检查"。
   */
  async recordRequired(
    input: RecordAuditInput,
    executor: AuditExecutor,
  ): Promise<void> {
    const log = this.buildLog(input);
    await this.insert(input, log.id, executor);
    this.logger.log(this.summary(input));
  }

  /** 按预约查询审计记录 */
  async listByBooking(bookingId: string, limit = 50): Promise<AuditLog[]> {
    const rows = (await this.db.execute(sql`
      SELECT * FROM booking_audit_log
      WHERE booking_id = ${bookingId}
      ORDER BY created_at DESC
      LIMIT ${Math.min(Math.max(limit, 1), 200)}
    `)) as unknown as AuditRow[];
    return rows.map(toAuditLog);
  }

  /** 最近审计记录（管理端） */
  async listRecent(limit = 100): Promise<AuditLog[]> {
    const rows = (await this.db.execute(sql`
      SELECT * FROM booking_audit_log
      ORDER BY created_at DESC
      LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `)) as unknown as AuditRow[];
    return rows.map(toAuditLog);
  }

  private buildLog(input: RecordAuditInput): AuditLog {
    return {
      id: randomUUID(),
      bookingId: input.bookingId,
      actorId: input.actorId,
      actorName: input.actorName,
      action: input.action,
      beforeState: input.beforeState,
      afterState: input.afterState,
      reason: input.reason,
      traceId: input.traceId,
      createdAt: Date.now(),
    };
  }

  private async insert(
    input: RecordAuditInput,
    id: string,
    executor: AuditExecutor,
  ): Promise<void> {
    await executor.execute(sql`
      INSERT INTO booking_audit_log
        (id, booking_id, actor_id, actor_name, action, before_state, after_state,
         reason, trace_id, created_at)
      VALUES (${id}, ${input.bookingId}, ${input.actorId}, ${input.actorName ?? null},
              ${input.action},
              ${input.beforeState !== undefined ? JSON.stringify(input.beforeState) : null}::jsonb,
              ${input.afterState !== undefined ? JSON.stringify(input.afterState) : null}::jsonb,
              ${input.reason ?? null}, ${input.traceId ?? null}, now())
    `);
  }

  private summary(input: RecordAuditInput): string {
    return `审计：${input.action} booking=${input.bookingId} actor=${input.actorId}${
      input.traceId ? ` trace=${input.traceId}` : ''
    }`;
  }

  /**
   * 降级路径的观测：写 `runtime_error_log`（与 outbox 死信、提醒失败同表同口径），
   * 由日报带出。打点自身失败只记日志，绝不外抛。
   */
  private async reportFailure(input: RecordAuditInput, reason: string): Promise<void> {
    try {
      await this.db.execute(sql`
        INSERT INTO runtime_error_log (fingerprint, source, message)
        VALUES (
          ${`audit_write_failed:${input.action}`.slice(0, 200)},
          'audit',
          ${`审计写入失败（${input.action} / ${input.bookingId}）：${reason}`.slice(0, 500)}
        )
        ON CONFLICT (fingerprint) DO UPDATE SET
          occurrence_count = runtime_error_log.occurrence_count + 1,
          last_seen_at = now(),
          message = EXCLUDED.message
      `);
    } catch (err) {
      this.logger.warn(
        `审计失败聚合写入失败（忽略）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
