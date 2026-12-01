import {
  BOOKING_STATUS_LABELS,
  toBookingStatusLabel,
} from '@shared/booking-status-labels';

describe('toBookingStatusLabel — 预约状态中文化映射', () => {
  it('覆盖 4 个状态域英文值 → 中文', () => {
    expect(toBookingStatusLabel('confirmed')).toBe('已确认');
    expect(toBookingStatusLabel('pending_approval')).toBe('待审批');
    expect(toBookingStatusLabel('replaced')).toBe('被替换');
    expect(toBookingStatusLabel('cancelled')).toBe('已取消');
    expect(BOOKING_STATUS_LABELS).toEqual({
      confirmed: '已确认',
      pending_approval: '待审批',
      replaced: '被替换',
      cancelled: '已取消',
    });
  });

  it('非状态域文案（待预约/新建）→ 兜底原样返回', () => {
    expect(toBookingStatusLabel('待预约')).toBe('待预约');
    expect(toBookingStatusLabel('新建')).toBe('新建');
  });

  it('收敛后的纯状态文案（不再拼主播名）→ 原样返回', () => {
    expect(toBookingStatusLabel('被高分替换')).toBe('被高分替换');
    expect(toBookingStatusLabel('单天累计超限，待管理员审批')).toBe(
      '单天累计超限，待管理员审批',
    );
    // 历史存量拼串文案仍兜底原样返回（旧 outbox 消息重放场景）
    expect(toBookingStatusLabel('已确认(张三)')).toBe('已确认(张三)');
    expect(toBookingStatusLabel('已被高分替换(李四胜出)')).toBe(
      '已被高分替换(李四胜出)',
    );
  });
});
