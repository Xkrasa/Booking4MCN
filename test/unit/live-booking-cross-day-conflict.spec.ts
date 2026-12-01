import { bookingAbsRange, rangesOverlap, getSurroundingDates } from '@shared/time-interval';

describe('LiveBooking Cross-Day Conflict & Range Overlap (P0-2)', () => {
  it('应当正确计算非跨夜预约的绝对小时范围', () => {
    // 2026-08-20 10:00 - 14:00
    const [start, end] = bookingAbsRange('2026-08-20', 10, 14);
    expect(end - start).toBe(4);
  });

  it('应当正确计算跨午夜预约的绝对小时范围（次日结束）', () => {
    // 2026-08-20 22:00 - 02:00 (跨午夜)
    const [start, end] = bookingAbsRange('2026-08-20', 22, 2);
    expect(end - start).toBe(4);
  });

  it('应当检出「昨天跨入今天」与「今天凌晨」的重叠冲突', () => {
    // 预约 A：8月20日 22:00 - 02:00 (占用 8月20日 22:00-24:00 与 8月21日 00:00-02:00)
    const rangeA = bookingAbsRange('2026-08-20', 22, 2);

    // 预约 B：8月21日 01:00 - 05:00 (与 A 在 8月21日 01:00-02:00 重叠)
    const rangeB = bookingAbsRange('2026-08-21', 1, 5);

    expect(rangesOverlap(rangeA, rangeB)).toBe(true);
    expect(rangesOverlap(rangeB, rangeA)).toBe(true);
  });

  it('应当检出「今天深夜跨入明天」与「明天凌晨」的重叠冲突', () => {
    // 预约 A：8月21日 20:00 - 03:00 (占用 8月21日 20:00-24:00 与 8月22日 00:00-03:00)
    const rangeA = bookingAbsRange('2026-08-21', 20, 3);

    // 预约 B：8月22日 02:00 - 06:00 (与 A 在 8月22日 02:00-03:00 重叠)
    const rangeB = bookingAbsRange('2026-08-22', 2, 6);

    expect(rangesOverlap(rangeA, rangeB)).toBe(true);
  });

  it('首尾相连的时段不应被判定为重叠', () => {
    // 预约 A：8月20日 22:00 - 02:00 (8月21日 02:00 结束)
    const rangeA = bookingAbsRange('2026-08-20', 22, 2);

    // 预约 B：8月21日 02:00 - 06:00 (8月21日 02:00 开始)
    const rangeB = bookingAbsRange('2026-08-21', 2, 6);

    expect(rangesOverlap(rangeA, rangeB)).toBe(false);
  });

  it('getSurroundingDates 应当正确生成前一天、当天、后一天', () => {
    const [prev, cur, next] = getSurroundingDates('2026-08-21');
    expect(prev).toBe('2026-08-20');
    expect(cur).toBe('2026-08-21');
    expect(next).toBe('2026-08-22');
  });
});
