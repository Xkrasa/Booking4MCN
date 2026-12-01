import type { PostgresJsDatabase } from '@server/platform';
import { normalizedEndHour } from '@shared/time-interval';

/**
 * 能执行 drizzle 查询的执行器：数据库连接池或事务句柄。
 *
 * 定义在并发原语之家，三条占用接缝共用——妆造接缝不该依赖直播接缝来拿一个类型。
 */
export type BookingExecutor =
  | PostgresJsDatabase
  | Parameters<Parameters<PostgresJsDatabase['transaction']>[0]>[0];

/**
 * 预约并发防线：进程内异步排队互斥锁 + 键推导的共用原语。
 *
 * **本模块已降级为接缝内部实现**：`server/modules/` 下不再有任何一处导入它——业务代码
 * 不再声明锁键、也不直接拿锁，那两件事都归三条占用接缝（`live-occupancy.ts` /
 * `makeup-occupancy.ts` / `debug-occupancy.ts`）。仍导出是因为接缝需要：
 * `withBookingLock`（加锁）、`roomDateKey` / `coveredDatesOfRange`（键格式与日期推导）、
 * `BookingExecutor`（执行器类型）。
 *
 * 背景与架构：
 * 1. 云原生多租户数据库网关与 PgBouncer 连接池禁用了底层的 `pg_advisory_xact_lock`；
 * 2. 数据库行级锁（`SELECT ... FOR UPDATE`）在空档时段无行可锁，无法单靠 SQL 阻止同毫秒双插；
 * 3. 因此在本层实现 `KeyedAsyncMutex`：`withBookingLock(keys, work)` 在事务外层按字典序升序获取锁、
 *    覆盖整个临界区并在 finally 中可靠释放；配合临界区内 `occupants(..., { forUpdate: true })`
 *    的复查（Double-check），杜绝并发空档重叠双插。
 * 4. **单实例部署前提**：`KeyedAsyncMutex` 是进程内 Map——横向扩容到多实例后各进程
 *    各持一份锁、互斥失效。届时的数据库层兜底：妆造/调试有条件唯一索引
 *    （23505→409，见两域 *.ddl.sql）；**直播域尚无数据库层防线**（区间占用无法用
 *    列级唯一索引表达，EXCLUDE 方案待定）。本前提此前散落在各服务注释与测试说明里，
 *    2026-09-20 验收票 14 收拢到唯一实现处。
 */

/** 能执行原生 SQL 的最小执行器（Drizzle db 或事务 tx 均满足） */
export interface SqlExecutor {
  execute(query: unknown): Promise<unknown>;
}

/** 进程内异步键锁，防止同房间同日期的并发写入竞态 */
export class KeyedAsyncMutex {
  private queues = new Map<string, Promise<void>>();

  async acquire(keys: string[]): Promise<() => void> {
    const sorted = [...new Set(keys)].sort();
    const releaseFns: Array<() => void> = [];

    for (const key of sorted) {
      const prev = this.queues.get(key) || Promise.resolve();
      let releaseFn!: () => void;
      const next = new Promise<void>((resolve) => {
        releaseFn = resolve;
      });
      // 记录尾部队列 promise（而非 next），收尾时据此比对并清理 Map，防止泄漏
      const tail = prev.then(() => next);
      this.queues.set(key, tail);
      await prev;
      releaseFns.push(() => {
        releaseFn();
        if (this.queues.get(key) === tail) {
          this.queues.delete(key);
        }
      });
    }

    return () => {
      releaseFns.reverse().forEach((fn) => fn());
    };
  }
}

export const bookingKeyMutex = new KeyedAsyncMutex();

/**
 * 包装一个异步写事务，在执行前按字典序升序获取所有 keys 的进程内排队锁，
 * 事务执行完成或回滚后在 finally 中可靠释放所有锁。
 */
export async function withBookingLock<T>(
  keys: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const release = await bookingKeyMutex.acquire(keys);
  try {
    return await fn();
  } finally {
    release();
  }
}

/** 生成单个锁键：`{roomId}:{date}` */
export function roomDateKey(roomId: string, date: string): string {
  return `${roomId}:${date}`;
}

/**
 * 计算某预约时段覆盖的所有自然日（YYYY-MM-DD）。
 * 跨午夜（endHour <= startHour）时结束时刻落在次日，需覆盖两个日期。
 */
export function coveredDatesOfRange(
  bookingDate: string,
  startHour: number,
  endHour: number,
): string[] {
  const dates = [bookingDate];
  const normEnd = normalizedEndHour(startHour, endHour);
  if (normEnd > 24) {
    const t = new Date(`${bookingDate}T00:00:00Z`).getTime();
    dates.push(new Date(t + 86400000).toISOString().slice(0, 10));
  }
  return dates;
}

// 直播域的两个键推导（跨午夜房间键、主播当日累计键）已随占用接缝下沉到
// `live-occupancy.ts`：键怎么算属于「占住一个时段」这件事，不该由调用方拼装。
