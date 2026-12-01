import { DEBUG_SLOT_MINUTES } from './debug-booking';
import {
  getBookingDaySegments,
  intervalDistanceMinutes,
} from './time-interval';

/**
 * 调试档期的**优先规则**（线下凭证 ADR-0024，撞档裁决 ADR-0022 决策 3）。
 *
 * 为什么独立成文件：这一块是「谁该拿到这个档期」的完整判定（线下凭证 → 撞档裁决），
 * 与档期几何、人群、封禁、确认都没有耦合；留在 `debug-booking.ts` 里会把那个
 * 文件持续推向千行，而它本该是「一眼能读完的规则表」。
 *
 * 依赖方向：本文件 import `debug-booking` 的档位表；`debug-booking` 只**再导出**本文件
 * （`export * from`），因此不会形成值层面的循环。
 */
/* ============================================================
 * 调试档期优先（线下凭证 ADR-0024 / 撞档裁决 ADR-0022 决策 3）
 * ============================================================ */

/**
 * 「线下凭证」的时间阈值（分钟，ADR-0024）：档位区间与该主播在系统内的在册直播时段
 * 间隔不超过它，才算线下。ADR-0022 曾要求「数仓经营类型 AND 邻近」双条件，
 * ADR-0024 起系统内邻近直播预约是线下的**唯一**判据（数仓 `actor_biz_type`
 * 与业务事实失准，已随本口径移除）。
 */
export const DEBUG_PRIORITY_WINDOW_MINUTES = 120;

/** 一条调试预约的「线下凭证」（ADR-0024，推翻 ADR-0022 决策 2 的数仓条件） */
export interface DebugOfflineEvidence {
  /** 距最近在册直播预约在阈值内（= 系统内搜得到她临近的直播间场次） */
  offline: boolean;
  /**
   * 档位与该主播当日**全部**在册直播预约的**最小**间隔分钟数；当日无在册直播时为 null。
   * 取最小距离而非创建时选中的那一条，避免「故意选一场远的来操纵优先」。
   * 可能大于阈值（此时 offline = false），调用方如实展示，不要截断。
   */
  distanceMinutes: number | null;
}

/** 撞档裁决结果 */
export type DebugSlotPriorityDecision =
  /** 档位空闲，直接占住 */
  | 'take'
  /** 胜出，挤占占用方 */
  | 'bump'
  /** 拒绝：双方都是线上（或都无凭证），先到先得 */
  | 'reject_occupied'
  /** 拒绝：占用方是线下主播，新预约不是 */
  | 'reject_offline_priority'
  /** 拒绝：双方都线下，占用方更近或同距 */
  | 'reject_closer_offline';

/** 一场在册直播预约（跨午夜由拆段处理，这里只要原始形状） */
export interface DebugLiveSlotRef {
  bookingDate: string;
  startHour: number;
  endHour: number;
}

/**
 * 档位区间与一组直播预约之间的最小间隔分钟数（重合为 0）。
 *
 * 跨午夜：把每场直播按日拆段（`getBookingDaySegments`），只比较落在**档期当日**的段，
 * 前一日跨入次日的段因此也能参与判定。
 * 无在册直播时返回 null——与「距离 0」区分开：空集不是「就在现场」。
 */
export function debugSlotDistanceMinutes(input: {
  slotIndex: number;
  slotDate: string;
  liveBookings: readonly DebugLiveSlotRef[];
}): number | null {
  const range = DEBUG_SLOT_MINUTES[input.slotIndex];
  if (!range || input.liveBookings.length === 0) return null;
  let best: number | null = null;
  for (const live of input.liveBookings) {
    const segments = getBookingDaySegments(
      live.bookingDate,
      live.startHour,
      live.endHour,
    );
    for (const segment of segments) {
      if (segment.date !== input.slotDate) continue;
      const distance = intervalDistanceMinutes(
        range.start,
        range.end,
        segment.startMinute,
        segment.endMinute,
      );
      if (best === null || distance < best) best = distance;
    }
  }
  return best;
}

/**
 * 组装一条预约的线下凭证（ADR-0024）：**系统内**搜得到临近的在册直播预约才算线下
 * ——当日全部在册直播的最小间隔不超过 `DEBUG_PRIORITY_WINDOW_MINUTES`。
 * 线上主播也可能偶然被排进直播间之外的日子，判定只认系统内的排期事实。
 */
export function resolveDebugOfflineEvidence(input: {
  distanceMinutes: number | null;
}): DebugOfflineEvidence {
  const offline =
    input.distanceMinutes !== null &&
    input.distanceMinutes <= DEBUG_PRIORITY_WINDOW_MINUTES;
  return {
    offline,
    distanceMinutes: input.distanceMinutes,
  };
}

/**
 * 撞档裁决（ADR-0022 决策 3）：线下 > 非线下；双方线下比距离，更近者胜；
 * 同距与其余组合一律保留占用方（先到先得）。**无时间窗口**——任何时刻都可挤占，
 * 与直播域的周五让步窗口无关。
 *
 * 占用方恒为 1 条：部分唯一索引 `uq_debug_booking_technician_slot` 保证同一
 * 调试师 × 日期 × 档期最多一条 confirmed。
 */
export function resolveDebugSlotPriority(input: {
  incoming: DebugOfflineEvidence;
  /** null = 档位空闲 */
  occupant: DebugOfflineEvidence | null;
}): DebugSlotPriorityDecision {
  const occupant = input.occupant;
  if (!occupant) return 'take';
  const incoming = input.incoming;
  if (!occupant.offline) return incoming.offline ? 'bump' : 'reject_occupied';
  if (!incoming.offline) return 'reject_offline_priority';
  const incomingDistance = incoming.distanceMinutes ?? Number.POSITIVE_INFINITY;
  const occupantDistance = occupant.distanceMinutes ?? Number.POSITIVE_INFINITY;
  return incomingDistance < occupantDistance ? 'bump' : 'reject_closer_offline';
}
