import type {
  DebugBookingStatus,
  LiveBookingStatus,
  MakeupBookingStatus,
} from '@shared/api.interface';

/**
 * 预约生命周期：active 仍占用时段，terminal 不再占用（见 ADR-0001「待审批预约同样占用时段」）。
 */
export type BookingLifecycle = 'active' | 'terminal';

/**
 * 生命周期表 —— 每个状态必须显式归类。
 * 用 `Record<Status, Lifecycle>` 而不是手写两个数组，是为了让新增状态时**编译器强制归类**：
 * 少写一个键就编译报错，而不是让它静默地既不算占用也不算终态。
 *
 * 直播与妆造是两张独立的表：妆造域没有「待审批」（见 CONTEXT.md），
 * 因此两个域的占用判定必须**各查自己那张表**，不做跨表回退。
 */
const LIVE_LIFECYCLE: Record<LiveBookingStatus, BookingLifecycle> = {
  confirmed: 'active',
  pending_approval: 'active',
  replaced: 'terminal',
  cancelled: 'terminal',
};

const MAKEUP_LIFECYCLE: Record<MakeupBookingStatus, BookingLifecycle> = {
  confirmed: 'active',
  replaced: 'terminal',
  cancelled: 'terminal',
};

const DEBUG_LIFECYCLE: Record<DebugBookingStatus, BookingLifecycle> = {
  confirmed: 'active',
  cancelled: 'terminal',
};

/**
 * 该调试预约是否仍占用调试档期。
 * 调试域的终态只有「已取消」——它没有「被替换」（调试预约无让步窗口，撞档一律先到先得）。
 */
export function isDebugActive(status: DebugBookingStatus): boolean {
  return DEBUG_LIFECYCLE[status] === 'active';
}

/**
 * 该直播预约是否仍占用时段（终态 = 已取消 / 被替换）。
 *
 * 只查直播生命周期表：数据库列是自由字符串，未知状态既不是 active 也不是 terminal，
 * 因此返回 false 而不是猜一个生命周期——与改动前的 SQL 行为保持一致。
 */
export function isLiveActive(status: LiveBookingStatus): boolean {
  return LIVE_LIFECYCLE[status] === 'active';
}

/**
 * 该妆造预约是否仍占用时段（终态 = 已取消 / 被替换；妆造域没有「待审批」）。
 *
 * 只查妆造生命周期表，因此不存在「妆造状态被直播表回答」的路径。
 */
export function isMakeupActive(status: MakeupBookingStatus): boolean {
  return MAKEUP_LIFECYCLE[status] === 'active';
}

/**
 * 「被替换」：系统内部事实（置换产生的终态）。
 * 它不占位，也不该出现在「本周实际发生了什么」的叙事里；而「已取消」要保留
 * （事后解释「那天为什么没播」需要它）。所以这个集合比「终态」窄，单独点名。
 */
export const REPLACED_LIVE_BOOKING_STATUS: LiveBookingStatus = 'replaced';

/** 占用集合由生命周期表派生，不手写，避免与终态集合漂移 */
export const ACTIVE_LIVE_BOOKING_STATUSES: readonly LiveBookingStatus[] = (
  Object.keys(LIVE_LIFECYCLE) as LiveBookingStatus[]
).filter((status) => LIVE_LIFECYCLE[status] === 'active');

export const ACTIVE_MAKEUP_BOOKING_STATUSES: readonly MakeupBookingStatus[] = (
  Object.keys(MAKEUP_LIFECYCLE) as MakeupBookingStatus[]
).filter((status) => MAKEUP_LIFECYCLE[status] === 'active');

export const ACTIVE_DEBUG_BOOKING_STATUSES: readonly DebugBookingStatus[] = (
  Object.keys(DEBUG_LIFECYCLE) as DebugBookingStatus[]
).filter((status) => DEBUG_LIFECYCLE[status] === 'active');
