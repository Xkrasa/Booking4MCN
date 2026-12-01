import { ConflictException } from '@nestjs/common';
import { and, eq, inArray, ne, type SQL } from 'drizzle-orm';
import type { PostgresJsDatabase } from '@server/platform';
import { makeupBooking } from '@server/database/schema';
import {
  ACTIVE_MAKEUP_BOOKING_STATUSES,
  isMakeupActive,
} from '@shared/booking-status';
import type { MakeupBookingStatus } from '@shared/api.interface';
import { recordBookingConflict } from './booking-conflict-stat';
import { roomDateKey, withBookingLock, type BookingExecutor } from './booking-lock';

/**
 * 妆造占用（化妆间 × 日期 × 档位）—— 与直播占用接缝同形，但更简单。
 *
 * 复杂度差异来自资源本身，不来自设计选择（ADR-0006 正是为此按资源分接缝）：
 * - **无跨日维度**：档位是固定 90 分钟的时钟档位，不存在跨午夜，所以锁键只有
 *   `roomDateKey(roomId, bookingDate)` 一把，也不会有「时段拆段逐日判定」。
 * - **无单日累计维度**：妆造没有「同一天累计超过 N 小时要审批」的规则，
 *   因此没有主播维度的第二把锁键。
 *
 * 接口与直播接缝一致（两个动作 + 忙则拒绝的文案由调用方给），
 * 但**不共用类型**——见 ADR-0006：没有多态需求，共用类型只会让三域被迫一起改。
 */

/** 一次妆造预约对「化妆间 × 日期 × 档位」的占用主张 */
export interface MakeupRange {
  roomId: string;
  bookingDate: string;
  slotIndex: number;
}

export interface MakeupOccupantsOptions {
  /** 排除正在被评估的那条预约 */
  excludeId?: string;
  /** 锁住命中的候选行；预检路径不加锁 */
  forUpdate?: boolean;
}

export interface MakeupOccupant {
  id: string;
  /** 妆造师（被占用的是「档位」，但档案上要显示是谁做的） */
  artistName: string;
  associatedSphId: string;
  associatedNickname: string | null;
  bookedBy: string | null;
  /** 数据库列是 varchar，域内取值保证来自 MakeupBookingStatus */
  status: string;
  createdAt: Date;
}

export interface MakeupClaimInput {
  range: MakeupRange;
  excludeId?: string;
  /**
   * 给定时：锁内复查只要发现占用者就抛这句文案（「先到先得」的常规路径）。
   * 省略时：占用者交给 `write` 自行裁决 —— **只有评分替换分支该省略**，
   * 因为它要比较的正是占用者，且需判断「占用者是否还是锁前那一个」。
   */
  busyMessage?: string;
}

export interface MakeupClaimContext {
  /** 事务句柄：`write` 内的读写都应使用它（跨表写入也在同一事务内） */
  executor: BookingExecutor;
  /** 锁内复查到的占用者（已排除 `excludeId`）；`busyMessage` 模式下必然为空数组 */
  occupants: MakeupOccupant[];
}

/** 同一化妆间同一天同一档位、仍处于非终态的预约 */
export async function occupants(
  executor: BookingExecutor,
  range: MakeupRange,
  options: MakeupOccupantsOptions = {},
): Promise<MakeupOccupant[]> {
  const conditions: SQL[] = [
    eq(makeupBooking.roomId, range.roomId),
    eq(makeupBooking.bookingDate, range.bookingDate),
    eq(makeupBooking.slotIndex, range.slotIndex),
    inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
  ];
  if (options.excludeId) {
    conditions.push(ne(makeupBooking.id, options.excludeId));
  }

  const query = executor
    .select({
      id: makeupBooking.id,
      artistName: makeupBooking.artistName,
      associatedSphId: makeupBooking.associatedSphId,
      associatedNickname: makeupBooking.associatedNickname,
      bookedBy: makeupBooking.bookedBy,
      status: makeupBooking.status,
      createdAt: makeupBooking.createdAt,
    })
    .from(makeupBooking)
    .where(and(...conditions));

  const rows = options.forUpdate ? await query.for('update') : await query;

  // 返回值是这个动作的后置契约：只包含仍占用的行、且不是 excludeId。
  // 状态兜底一次，使「占用 = 非终态」（ADR-0001）成为接缝上可测的契约，
  // 而不只是 SQL 里的一行条件。
  return rows.filter(
    (row) =>
      row.id !== options.excludeId &&
      isMakeupActive(row.status as MakeupBookingStatus),
  );
}

/**
 * 占住一个档位：加锁 → 开事务 → 锁内复查占用 → 交给 `write`。
 *
 * 忙碌出口两种形态由 `busyMessage` 选择，见 `MakeupClaimInput.busyMessage`。
 */
export async function claim<T>(
  db: PostgresJsDatabase,
  input: MakeupClaimInput,
  write: (ctx: MakeupClaimContext) => Promise<T>,
): Promise<T> {
  const keys = makeupClaimLockKeys(input.range);
  return withBookingLock(keys, () =>
    db.transaction(async (tx) => {
      const found = await occupants(tx, input.range, {
        excludeId: input.excludeId,
        forUpdate: true,
      });
      if (found.length > 0 && input.busyMessage) {
        // 冲突打点用外层连接池而非事务句柄：拒绝即回滚，事务内写入会被一并回滚。
        // 口径见 booking-conflict-stat.ts（只打接缝拒绝点）。
        recordBookingConflict(db, {
          domain: 'makeup',
          resourceKey: input.range.roomId,
          bookingDate: input.range.bookingDate,
          slotKey: String(input.range.slotIndex),
        });
        throw new ConflictException(input.busyMessage);
      }
      return write({ executor: tx, occupants: found });
    }),
  );
}

/**
 * 锁键：化妆间 × 日期。妆造档位不跨午夜，所以一天一把就够。
 *
 * 导出是给**跨资源**的调用方用的：联合预约（直播 + 妆造同事务）需要把两个资源的
 * 锁键合并成一个集合同次加锁；键本身仍由拥有该资源的接缝推导。
 */
export function makeupClaimLockKeys(range: MakeupRange): string[] {
  return [roomDateKey(range.roomId, range.bookingDate)];
}
