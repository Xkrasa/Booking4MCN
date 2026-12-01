import {
  isMakeupCancelNoShow,
  calcBanScore,
} from '@shared/makeup-booking';

describe('isMakeupCancelNoShow (妆造取消爽约判定)', () => {
  // 第 4 档：18:30 开始（1110 分钟 = 18 * 60 + 30）
  const bookingDate = '2026-08-24';
  const slotIndex = 4;

  it('提前 3 小时取消（如 15:30 取消 18:30 档）应判定为正常取消 (false)', () => {
    const nowMs = new Date('2026-08-24T15:30:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(false);
  });

  it('提前 2 小时整取消（16:30 取消 18:30 档）应判定为正常取消 (false)', () => {
    const nowMs = new Date('2026-08-24T16:30:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(false);
  });

  it('提前 1 小时 59 分钟取消（16:31 取消 18:30 档）应判定为爽约 (true)', () => {
    const nowMs = new Date('2026-08-24T16:31:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(true);
  });

  it('提前 25 分钟取消（18:05 取消 18:30 档）应判定为爽约 (true)', () => {
    const nowMs = new Date('2026-08-24T18:05:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(true);
  });

  it('超过开化时间后取消（18:45 取消 18:30 档）应判定为爽约 (true)', () => {
    const nowMs = new Date('2026-08-24T18:45:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(true);
  });

  it('提前 1 天取消（前一天任意时间）应判定为正常取消 (false)', () => {
    const nowMs = new Date('2026-08-23T18:00:00+08:00').getTime();
    expect(isMakeupCancelNoShow(bookingDate, slotIndex, nowMs)).toBe(false);
  });
});

describe('calcBanScore (违约与迟到折算封禁判定)', () => {
  it('1 次爽约违约 + 0 次迟到 = 1 分（不封禁）', () => {
    expect(calcBanScore(1, 0)).toBe(1);
  });

  it('2 次爽约违约 + 0 次迟到 = 2 分（触发封禁）', () => {
    expect(calcBanScore(2, 0)).toBe(2);
  });

  it('1 次爽约违约 + 2 次迟到 = 2 分（触发封禁）', () => {
    expect(calcBanScore(1, 2)).toBe(2);
  });

  it('0 次爽约违约 + 4 次迟到 = 2 分（触发封禁）', () => {
    expect(calcBanScore(0, 4)).toBe(2);
  });
});
