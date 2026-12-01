import { ConflictException } from '@nestjs/common';
import { and, eq, inArray, ne, type SQL } from 'drizzle-orm';
import type { PostgresJsDatabase } from '@server/platform';
import { debugBooking } from '@server/database/schema';
import { ACTIVE_DEBUG_BOOKING_STATUSES, isDebugActive } from '@shared/booking-status';
import type { DebugBookingStatus } from '@shared/api.interface';
import { recordBookingConflict } from './booking-conflict-stat';
import { roomDateKey, withBookingLock, type BookingExecutor } from './booking-lock';

/**
 * 调试占用（调试师 × 日期 × 档期）。
 *
 * 与另两条接缝的差异，都由资源与既有决策决定（ADR-0006、ADR-0022）：
 *
 * 1. **有占用不直接抛**。自 ADR-0022 起，撞档要先按线下凭证裁决（线下优先、可挤占线上单），
 *    所以接缝把锁内占用者交给 `write`，由调用方决定「占住／挤占／拒绝」。
 *    拒绝必须走 `ctx.reject(message)`——冲突打点因此仍只有接缝这一个落点。
 * 2. **原子性**：空档位 = 只锁不开事务（插入是一次写，没有可撕裂的中间态）；
 *    有占用 = 在锁内开事务并 `for update` 复查，再交给 `write`——因为挤占是两写
 *    （取消占用 + 插入新单），中途失败会留下「被挤占的人已取消、挤占的人没落库」的空档。
 *    拒绝路径也会在同一个事务里回滚（代价是一次空事务，换来不做「先猜结果再决定开不开事务」）。
 * 3. **锁键只到日期**：档期是固定时钟档期、不跨午夜，一天一把即可。
 */

/** 一次调试预约对「调试师 × 日期 × 档期」的占用主张 */
export interface DebugRange {
  technicianId: string;
  bookingDate: string;
  slotIndex: number;
}

export interface DebugOccupantsOptions {
  /** 排除正在被评估的那条预约 */
  excludeId?: string;
  /**
   * 锁住命中的候选行。
   *
   * 只在**调用方自己处于事务内**时才有意义——在连接池上执行 `FOR UPDATE`
   * 会随语句结束立即释放行锁。挤占路径由 `claim` 在事务内传 true。
   */
  forUpdate?: boolean;
}

export interface DebugOccupant {
  id: string;
  bookingDate: string;
  technicianId: string;
  slotIndex: number;
  /** 数据库列是 varchar，域内取值保证来自 DebugBookingStatus */
  status: string;
  createdAt: Date;
  // 以下四项供撞档裁决计算「对方」的线下凭证，以及通知对方运营（ADR-0022 决策 9）
  streamerNickname: string;
  streamerSphId: string | null;
  operatorName: string;
  /** 预约发起人的平台 userId；通知走运营姓名 → open_id 的映射，这里只作追溯 */
  bookedBy: string | null;
}

export interface DebugClaimInput {
  range: DebugRange;
}

export interface DebugClaimContext {
  /** 执行器：空档位是连接池；有占用时是事务句柄（两写必须原子） */
  executor: BookingExecutor;
  /** 锁内复查到的占用者（同一档期最多 1 条，见 uq_debug_booking_technician_slot） */
  occupants: DebugOccupant[];
  /** 拒绝占用：记冲突打点并抛 409。这是接缝唯一的冲突出口 */
  reject: (message: string) => never;
}

/** 同一调试师同一天同一档期、仍处于非终态的预约 */
export async function occupants(
  executor: BookingExecutor,
  range: DebugRange,
  options: DebugOccupantsOptions = {},
): Promise<DebugOccupant[]> {
  const conditions: SQL[] = [
    eq(debugBooking.technicianId, range.technicianId),
    eq(debugBooking.bookingDate, range.bookingDate),
    eq(debugBooking.slotIndex, range.slotIndex),
    inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
  ];
  if (options.excludeId) {
    conditions.push(ne(debugBooking.id, options.excludeId));
  }

  const query = executor
    .select({
      id: debugBooking.id,
      bookingDate: debugBooking.bookingDate,
      technicianId: debugBooking.technicianId,
      slotIndex: debugBooking.slotIndex,
      status: debugBooking.status,
      createdAt: debugBooking.createdAt,
      streamerNickname: debugBooking.streamerNickname,
      streamerSphId: debugBooking.streamerSphId,
      operatorName: debugBooking.operatorName,
      bookedBy: debugBooking.bookedBy,
    })
    .from(debugBooking)
    .where(and(...conditions));

  const rows = options.forUpdate ? await query.for('update') : await query;

  // 返回值是这个动作的后置契约：只包含仍占用的行、且不是 excludeId。
  // 状态兜底一次，使「占用 = 非终态」（ADR-0001）成为接缝上可测的契约。
  return rows.filter(
    (row) =>
      row.id !== options.excludeId &&
      isDebugActive(row.status as DebugBookingStatus),
  );
}

/**
 * 占住一个档期：加锁 → 复查占用 → 交给 `write`（空档位直接写、有占用则开事务）。
 *
 * 接缝不自己决定「撞档怎么办」：裁决规则在 `shared/debug-booking` 的
 * `resolveDebugSlotPriority`（ADR-0022 决策 3），调用方据此调用 `ctx.reject`
 * 或挤占后写入。
 */
export async function claim<T>(
  db: PostgresJsDatabase,
  input: DebugClaimInput,
  write: (ctx: DebugClaimContext) => Promise<T>,
): Promise<T> {
  return withBookingLock(debugClaimLockKeys(input.range), async () => {
    const found = await occupants(db, input.range);
    if (found.length === 0) {
      return write({
        executor: db,
        occupants: [],
        reject: makeReject(db, input.range),
      });
    }
    // 有占用 → 可能是挤占：两写必须原子。冲突打点用外层连接池而非事务句柄，
    // 否则拒绝时随事务一起回滚，打点就消失了（口径见 booking-conflict-stat.ts）。
    return db.transaction(async (tx) => {
      const locked = await occupants(tx, input.range, { forUpdate: true });
      return write({
        executor: tx,
        occupants: locked,
        reject: makeReject(db, input.range),
      });
    });
  });
}

/** 锁键：调试师 × 日期。档期是固定时钟档期，不跨午夜，所以一天一把。 */
export function debugClaimLockKeys(range: DebugRange): string[] {
  return [roomDateKey(range.technicianId, range.bookingDate)];
}

function makeReject(
  db: PostgresJsDatabase,
  range: DebugRange,
): (message: string) => never {
  return (message: string): never => {
    recordBookingConflict(db, {
      domain: 'debug',
      resourceKey: range.technicianId,
      bookingDate: range.bookingDate,
      slotKey: String(range.slotIndex),
    });
    throw new ConflictException(message);
  };
}
