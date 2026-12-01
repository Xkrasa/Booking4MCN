import { Logger } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { bookingConflictStat } from '@server/database/schema';

/**
 * 预约冲突打点（清理路径见 `booking-conflict-stat.ddl.sql`）。
 *
 * 口径：只打三条接缝的 `busyMessage` 拒绝点（接缝是占用判定的单一真相）。
 * 妆造先到先得/评分拒绝、直播置换分支是调用方拿到 occupants 后自行抛错，
 * 不经 `busyMessage`，不计入统计。
 *
 * fire-and-forget：观测写入失败绝不影响预约主流程（成功或原有拒绝文案）——
 * **同步抛错与 Promise 拒绝两条路径都必须吞**。`void` 只丢弃返回值，捕获不了同步异常，
 * 所以两条路径分开处理（见 `recordBookingConflict`）。
 *
 * US7 红线：**表里不落被拒者身份**。库侧 `_created_by` 默认取
 * `current_setting('app.user_id')`，而打点发生在**被拒请求的会话内**，默认值会落成
 * 被拒者本人 —— 故写入时显式置空压过它（该列可空）。见 `recordBookingConflict`。
 *
 * 决策为「不做 soft lock」时，按 DDL 文件头部注释的清理路径整体删除。
 */

const logger = new Logger('BookingConflictStat');

export type BookingConflictDomain = 'live' | 'makeup' | 'debug';

export interface BookingConflictPoint {
  domain: BookingConflictDomain;
  resourceKey: string;
  bookingDate: string;
  slotKey: string;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function recordBookingConflict(
  db: PostgresJsDatabase,
  point: BookingConflictPoint,
): void {
  try {
    void db
      .insert(bookingConflictStat)
      .values({
        domain: point.domain,
        resourceKey: point.resourceKey,
        bookingDate: point.bookingDate,
        slotKey: point.slotKey,
        // US7 红线：不落被拒者身份。库侧默认取会话用户，打点又在被拒请求的会话内，
        // 不显式置空就会把「谁被拒了」写进表 —— 该列可空，置空不需要 DDL 变更。
        createdBy: null,
      })
      .catch((error: unknown) => {
        logger.warn(`冲突打点写入失败（不影响预约主流程）: ${describeError(error)}`);
      });
  } catch (error: unknown) {
    // `db.insert(...)` 自身同步抛错：`void` 丢弃不了同步异常，必须在此吞掉。
    // 否则异常会逃逸进接缝，顶替本该抛出的 `ConflictException(busyMessage)`——
    // 一次观测写入的故障会变成一次预约请求的 500。
    logger.warn(`冲突打点写入失败（不影响预约主流程）: ${describeError(error)}`);
  }
}
