import { ConflictException } from '@nestjs/common';
import { and, eq, inArray, ne, type SQL } from 'drizzle-orm';
import type { PostgresJsDatabase } from '@server/platform';
import { liveBooking } from '@server/database/schema';
import { ACTIVE_LIVE_BOOKING_STATUSES, isLiveActive } from '@shared/booking-status';
import {
  bookingAbsRange,
  getSurroundingDates,
  rangesOverlap,
} from '@shared/time-interval';
import type { LiveBookingStatus } from '@shared/api.interface';
import { recordBookingConflict } from './booking-conflict-stat';
import {
  coveredDatesOfRange,
  roomDateKey,
  withBookingLock,
  type BookingExecutor,
} from './booking-lock';

/**
 * 直播占用（房间 × 时间区间）—— 读「谁占着」，写「锁内复查后占住或拒绝」。
 *
 * 接口只有两个动作（见 ADR-0006：占用接缝按资源分三条，不抽共用泛型接口）：
 * - `occupants`：谁占着这个时段。只查询、只返回行，**抛什么异常留给调用方** ——
 *   预检、审批、改签各有自己的文案语境。
 * - `claim`：锁内复查占用，然后要么由模块按 `busyMessage` 拒绝，要么把占用者交给 `write` 自行裁决。
 *
 * 占用口径由 `ACTIVE_LIVE_BOOKING_STATUSES`（非终态）单一来源决定，见 ADR-0001。
 *
 * 并发机制（键推导、进程内键锁、事务、`forUpdate` 复查）全部在模块内部：
 * 原子性策略属于资源（本域 = 键锁 + 事务），调用方不声明。
 */

/** 一次直播预约对「房间 × 时间区间」的占用主张 */
export interface LiveRange {
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
}

export interface OccupantsOptions {
  /** 排除正在被评估或更新的那条预约（审批、改签时传自身 id） */
  excludeId?: string;
  /** 锁住命中的候选行；预检路径不加锁 */
  forUpdate?: boolean;
}

export interface LiveOccupant {
  id: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  /** 数据库列是 varchar，域内取值保证来自 LiveBookingStatus */
  status: string;
  streamerNickname: string;
  streamerSphId: string;
  operatorName: string;
  bookedBy: string | null;
  createdAt: Date;
}

export interface LiveClaimInput {
  range: LiveRange;
  /** 占用主体：用于「同一主播同一自然日」的累计时长锁键 */
  streamer: { sphId?: string | null; nickname: string };
  /** 排除自身（审批、改签） */
  excludeId?: string;
  /**
   * 改签时的原时段。键集取「新时段 ∪ 原时段」的并集 —— 只锁新时段的话，
   * 两条交错的改签请求理论上能把两条预约挪成重叠。
   */
  previousRange?: LiveRange;
  /**
   * 额外锁键：**跨资源组合**用的入口（联合预约要在同一次加锁里同时占住直播房间
   * 与妆造档位）。键必须由**拥有该资源的接缝**推导——调用方可传
   * `makeupClaimLockKeys(range)`，但不得自己拼 `roomDateKey`。
   *
   * 参数本身保留：跨资源操作天然需要把两个资源的键并成一个集合，
   * 这不是「调用方拼锁键」的回潮，而是资源边界处的组装。
   */
  extraLockKeys?: string[];
  /**
   * 给定时：锁内复查只要发现占用者就抛这句文案（「先到先得」的常规路径）。
   * 省略时：占用者交给 `write` 自行裁决 —— **只有评分置换分支该省略**，
   * 因为占用者正是它要比较并替换的对象，一见即抛会让它永远走不下去。
   */
  busyMessage?: string;
}

export interface LiveClaimContext {
  /** 事务句柄：`write` 内的读写都应使用它（跨表写入也在同一事务内） */
  executor: BookingExecutor;
  /** 锁内复查到的占用者（已排除 `excludeId`）；`busyMessage` 模式下必然为空数组 */
  occupants: LiveOccupant[];
}

/** 「与目标时段相交的占用」查询：查 date-1/date/date+1 三天后按绝对小时区间求交 */
export async function occupants(
  executor: BookingExecutor,
  range: LiveRange,
  options: OccupantsOptions = {},
): Promise<LiveOccupant[]> {
  const [prevDate, curDate, nextDate] = getSurroundingDates(range.bookingDate);
  const targetAbs = bookingAbsRange(range.bookingDate, range.startHour, range.endHour);

  const conditions: SQL[] = [
    eq(liveBooking.roomId, range.roomId),
    inArray(liveBooking.bookingDate, [prevDate, curDate, nextDate]),
    inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
  ];
  if (options.excludeId) {
    conditions.push(ne(liveBooking.id, options.excludeId));
  }

  const query = executor
    .select({
      id: liveBooking.id,
      bookingDate: liveBooking.bookingDate,
      startHour: liveBooking.startHour,
      endHour: liveBooking.endHour,
      status: liveBooking.status,
      streamerNickname: liveBooking.streamerNickname,
      streamerSphId: liveBooking.streamerSphId,
      operatorName: liveBooking.operatorName,
      bookedBy: liveBooking.bookedBy,
      createdAt: liveBooking.createdAt,
    })
    .from(liveBooking)
    .where(and(...conditions));

  const rows = options.forUpdate ? await query.for('update') : await query;

  // 返回值是这个动作的后置契约：只包含仍占用时段、与目标区间相交、且不是 excludeId 的行。
  // 重叠判定本来就在 JS 里做（绝对小时区间），状态与自身排除同样在此兜底一次——
  // 使「占用 = 非终态」（ADR-0001）成为接缝上可测的契约，而不只是 SQL 里的一行条件。
  return rows.filter(
    (row) =>
      row.id !== options.excludeId &&
      isLiveActive(row.status as LiveBookingStatus) &&
      rangesOverlap(targetAbs, bookingAbsRange(row.bookingDate, row.startHour, row.endHour)),
  );
}

/**
 * 占住一个时段：推导锁键 → 加锁 → 开事务 → 锁内复查占用 → 交给 `write`。
 *
 * 忙碌出口两种形态由 `busyMessage` 选择，见 `LiveClaimInput.busyMessage`。
 */
export async function claim<T>(
  db: PostgresJsDatabase,
  input: LiveClaimInput,
  write: (ctx: LiveClaimContext) => Promise<T>,
): Promise<T> {
  const keys = liveClaimLockKeys(input);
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
          domain: 'live',
          resourceKey: input.range.roomId,
          bookingDate: input.range.bookingDate,
          slotKey: `${input.range.startHour}-${input.range.endHour}`,
        });
        throw new ConflictException(input.busyMessage);
      }
      return write({ executor: tx, occupants: found });
    }),
  );
}

/**
 * 单场超过 6 小时、或单天累计（含本次）超过 6 小时 → 待审批。
 *
 * 抽成纯函数是为了让这条规则**第一次可测**：它此前内联在创建路径里，
 * 没有接口、也就没有测试钉得住它。
 */
export function decideApprovalStatus(
  durationHours: number,
  dailyHoursBefore: number,
): LiveBookingStatus {
  return durationHours > 6 || dailyHoursBefore + durationHours > 6
    ? 'pending_approval'
    : 'confirmed';
}

/**
 * 键集 = keys(新时段) ∪ keys(原时段) ∪ extraLockKeys ∪ 主播当日累计键。
 *
 * **不属于占用接口**（接口只有 `occupants` 与 `claim`）：导出它是为了并发验收测试
 * 能断言「跨午夜生成当日 + 次日两把键」这类不变量，以及排查「锁为什么没排上」。
 */
export function liveClaimLockKeys(input: LiveClaimInput): string[] {
  const keys = new Set<string>();
  const ranges = [input.range, input.previousRange].filter(
    (range): range is LiveRange => Boolean(range),
  );
  for (const range of ranges) {
    for (const date of coveredDatesOfRange(range.bookingDate, range.startHour, range.endHour)) {
      keys.add(roomDateKey(range.roomId, date));
    }
  }
  for (const key of input.extraLockKeys ?? []) keys.add(key);

  // 单天累计时长的串行化键：同一主播（SphID 或昵称）同一自然日的提交互斥。
  // 配合锁内复查单日累计，防止并发提交双双绕过累计 >6 小时的审批门槛。
  // 占位值（新人试播）不是真实主播标识，不能参与按 SphID 的匹配。
  const sphId = (input.streamer.sphId ?? '').trim();
  if (sphId && sphId !== 'TRIAL' && sphId !== 'NEW_STREAMER') {
    keys.add(`daily:sph:${sphId}:${input.range.bookingDate}`);
  }
  const nickname = input.streamer.nickname?.trim();
  if (nickname) {
    keys.add(`daily:nick:${nickname}:${input.range.bookingDate}`);
  }
  return [...keys];
}
