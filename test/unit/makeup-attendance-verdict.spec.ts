import { judgeMakeupAttendance, MAKEUP_SLOT_START_MINUTES } from '@shared/makeup-booking';

/**
 * 妆造师考勤判定测试：
 *  - 到岗 ≤ 档位开始时间 → 正常履约（normal）
 *  - 到岗 ≤ 档位开始 + 15 分钟 → 迟到（late）
 *  - 到岗 >  档位开始 + 15 分钟 → 违约（breach）
 *
 * 档位时间 2026-10-28 整体后移：13:00 / 14:40 / 16:20 / 18:30 / 20:10。
 */
describe('妆造师考勤判定 — 迟到/违约阈值', () => {
  it('第 1 档（13:00）准时 13:00 到岗 → 正常履约', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[1], 13 * 60)).toBe('normal');
  });

  it('第 1 档（13:00）提前 10 分钟到岗 → 正常履约（早到不记迟到）', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[1], 12 * 60 + 50)).toBe('normal');
  });

  it('第 1 档（13:00）到岗 13:15 → 迟到（恰好 15 分钟）', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[1], 13 * 60 + 15)).toBe('late');
  });

  it('第 1 档（13:00）到岗 13:16 → 违约（超过 15 分钟）', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[1], 13 * 60 + 16)).toBe('breach');
  });

  it('第 2 档（14:40）到岗 14:55 → 迟到', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[2], 14 * 60 + 55)).toBe('late');
  });

  it('第 2 档（14:40）到岗 14:56 → 违约', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[2], 14 * 60 + 56)).toBe('breach');
  });

  it('第 5 档（20:10）到岗 20:25 → 迟到', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[5], 20 * 60 + 25)).toBe('late');
  });

  it('第 5 档（20:10）到岗 20:40 → 违约', () => {
    expect(judgeMakeupAttendance(MAKEUP_SLOT_START_MINUTES[5], 20 * 60 + 40)).toBe('breach');
  });

  it('各档位开始时间均为预期值（13:00/14:40/16:20/18:30/20:10）', () => {
    expect(MAKEUP_SLOT_START_MINUTES[1]).toBe(780);
    expect(MAKEUP_SLOT_START_MINUTES[2]).toBe(880);
    expect(MAKEUP_SLOT_START_MINUTES[3]).toBe(980);
    expect(MAKEUP_SLOT_START_MINUTES[4]).toBe(1110);
    expect(MAKEUP_SLOT_START_MINUTES[5]).toBe(1210);
  });
});
