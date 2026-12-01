import {
  ACTIVE_LIVE_BOOKING_STATUSES,
  ACTIVE_MAKEUP_BOOKING_STATUSES,
  isLiveActive,
  isMakeupActive,
} from '@shared/booking-status';

/**
 * 预约生命周期：占用 = 非终态。
 * 口径来自 ADR-0001（待审批预约同样占用时段）——期望值是决策本身，不是实现的重算。
 */
describe('booking-status — 预约生命周期（占用 = 非终态）', () => {
  it('直播占用集合恰好是「已确认 + 待审批」', () => {
    expect([...ACTIVE_LIVE_BOOKING_STATUSES].sort()).toEqual(['confirmed', 'pending_approval']);
  });

  it('妆造占用集合恰好是「已确认」（妆造域没有待审批状态）', () => {
    expect([...ACTIVE_MAKEUP_BOOKING_STATUSES].sort()).toEqual(['confirmed']);
  });

  it('直播域：终态是「已取消 + 被替换」，已确认与待审批都不是终态', () => {
    expect(isLiveActive('cancelled')).toBe(false);
    expect(isLiveActive('replaced')).toBe(false);
    expect(isLiveActive('confirmed')).toBe(true);
    expect(isLiveActive('pending_approval')).toBe(true);
  });

  it('妆造域：只有「已确认」占用时段', () => {
    expect(isMakeupActive('confirmed')).toBe(true);
    expect(isMakeupActive('cancelled')).toBe(false);
    expect(isMakeupActive('replaced')).toBe(false);
  });

  it('两个域各自的占用与终态集合互斥且覆盖其全部状态', () => {
    const live = ['confirmed', 'pending_approval', 'replaced', 'cancelled'] as const;
    expect(ACTIVE_LIVE_BOOKING_STATUSES.filter((s) => !isLiveActive(s))).toEqual([]);
    expect(
      new Set([...ACTIVE_LIVE_BOOKING_STATUSES, ...live.filter((s) => !isLiveActive(s))]),
    ).toEqual(new Set(live));

    const makeup = ['confirmed', 'replaced', 'cancelled'] as const;
    expect(ACTIVE_MAKEUP_BOOKING_STATUSES.filter((s) => !isMakeupActive(s))).toEqual([]);
    expect(
      new Set([...ACTIVE_MAKEUP_BOOKING_STATUSES, ...makeup.filter((s) => !isMakeupActive(s))]),
    ).toEqual(new Set(makeup));
  });
});
