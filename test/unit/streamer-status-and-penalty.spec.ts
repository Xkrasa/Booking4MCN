import { isLiveCancelNoShow, resolveBookingStatusFromVerdict } from '@shared/live-attendance';
import { calcBanScore, isMakeupCancelNoShow, judgeMakeupAttendance } from '@shared/makeup-booking';

describe('主播状态判定与惩罚机制规则套件 (Streamer Status & Penalty Spec)', () => {
  describe('1. 直播间与化妆间取消时限爽约判定 (Cancel No-show Rules)', () => {
    it('直播间：开播前不足 30 分钟取消应判定为违约爽约 (isLiveCancelNoShow = true)', () => {
      // 设定预约：2026-08-25 14:00 开播（北京时间戳）
      const bookingDate = '2026-08-25';
      const startHour = 14;
      const slotMs = new Date('2026-08-25T14:00:00+08:00').getTime();

      // 距离开播前 20 分钟取消（13:40）-> < 30min -> true (爽约)
      const cancelAt1340 = slotMs - 20 * 60 * 1000;
      expect(isLiveCancelNoShow(bookingDate, startHour, cancelAt1340)).toBe(true);

      // 距离开播前 29 分钟取消（13:31）-> < 30min -> true (爽约)
      const cancelAt1331 = slotMs - 29 * 60 * 1000;
      expect(isLiveCancelNoShow(bookingDate, startHour, cancelAt1331)).toBe(true);

      // 距离开播前 30 分钟取消（13:30）-> >= 30min -> false (正常取消)
      const cancelAt1330 = slotMs - 30 * 60 * 1000;
      expect(isLiveCancelNoShow(bookingDate, startHour, cancelAt1330)).toBe(false);

      // 距离开播前 2 小时取消（12:00）-> >= 30min -> false (正常取消)
      const cancelAt1200 = slotMs - 120 * 60 * 1000;
      expect(isLiveCancelNoShow(bookingDate, startHour, cancelAt1200)).toBe(false);
    });

    it('化妆间：开化前不足 2 小时 (120min) 取消判定为违约爽约 (isMakeupCancelNoShow = true)', () => {
      // 档位 1: 13:00 开化（2026-10-28 起整体后移）
      const bookingDate = '2026-08-25';
      const slotIndex = 1;
      const slotMs = new Date('2026-08-25T13:00:00+08:00').getTime();

      // 距离开化前 90 分钟取消（11:30）-> < 120min -> true (爽约)
      const cancelAt0930 = slotMs - 90 * 60 * 1000;
      expect(isMakeupCancelNoShow(bookingDate, slotIndex, cancelAt0930)).toBe(true);

      // 距离开化前 130 分钟取消（10:50）-> >= 120min -> false (正常取消)
      const cancelAt0850 = slotMs - 130 * 60 * 1000;
      expect(isMakeupCancelNoShow(bookingDate, slotIndex, cancelAt0850)).toBe(false);
    });
  });

  describe('2. 化妆间到岗考勤判定 (Makeup Attendance Verdict)', () => {
    it('准时/早到为正常履约 (normal)，迟到 <= 15 分钟为迟到 (late)，迟到 > 15 分钟为违约 (breach)', () => {
      const slotStart = 11 * 60; // 11:00 = 660min

      // 准时到岗（11:00）-> normal
      expect(judgeMakeupAttendance(slotStart, 660)).toBe('normal');

      // 提前 10 分钟到岗（10:50 = 650min）-> normal
      expect(judgeMakeupAttendance(slotStart, 650)).toBe('normal');

      // 迟到 10 分钟（11:10 = 670min）-> <= 15min -> late
      expect(judgeMakeupAttendance(slotStart, 670)).toBe('late');

      // 迟到 15 分钟（11:15 = 675min）-> <= 15min -> late
      expect(judgeMakeupAttendance(slotStart, 675)).toBe('late');

      // 迟到 16 分钟（11:16 = 676min）-> > 15min -> breach
      expect(judgeMakeupAttendance(slotStart, 676)).toBe('breach');

      // 迟到 30 分钟（11:30 = 690min）-> > 15min -> breach
      expect(judgeMakeupAttendance(slotStart, 690)).toBe('breach');
    });
  });

  describe('3. 违约与迟到折算分公式 (Ban Score Formula)', () => {
    it('折算公式：违约次数 + floor(迟到次数 / 2)；妆造封禁阈值 ≥4（2026-08-31 改版）', () => {
      // 场景 1：违约 2 次，迟到 0 次 -> 2 分 -> 触发封禁
      expect(calcBanScore(2, 0)).toBe(2);

      // 场景 2：迟到 4 次，违约 0 次 -> 0 + 2 = 2 分 -> 触发封禁（违约2次 = 迟到4次）
      expect(calcBanScore(0, 4)).toBe(2);

      // 场景 3：违约 1 次，迟到 2 次 -> 1 + 1 = 2 分 -> 触发封禁
      expect(calcBanScore(1, 2)).toBe(2);

      // 场景 4：迟到 3 次，违约 0 次 -> 0 + 1 = 1 分 -> 不触发封禁（迟到预警）
      expect(calcBanScore(0, 3)).toBe(1);

      // 场景 5：违约 1 次，迟到 1 次 -> 1 + 0 = 1 分 -> 不触发封禁（迟到预警）
      expect(calcBanScore(1, 1)).toBe(1);

      // 场景 6：迟到 5 次，违约 0 次 -> 0 + 2 = 2 分
      expect(calcBanScore(0, 5)).toBe(2);
    });
  });

  describe('4. 排班三色灯当场考勤状态映射 (Booking Status Light)', () => {
    it('违约类 verdict → breach 红灯', () => {
      for (const verdict of ['breach', 'no_show', 'absent']) {
        expect(resolveBookingStatusFromVerdict(verdict).status).toBe('breach');
      }
    });

    it('迟到 verdict → late 黄灯；守约/未知 → normal 绿灯', () => {
      expect(resolveBookingStatusFromVerdict('late').status).toBe('late');
      expect(resolveBookingStatusFromVerdict('on_time').status).toBe('normal');
      expect(resolveBookingStatusFromVerdict(undefined).status).toBe('normal');
    });

    it('每个状态附带面向管理员的中文说明', () => {
      const breach = resolveBookingStatusFromVerdict('breach');
      const late = resolveBookingStatusFromVerdict('late');
      const normal = resolveBookingStatusFromVerdict('on_time');
      expect(breach.reason).toContain('违约');
      expect(late.reason).toContain('迟到');
      expect(normal.reason).toContain('正常');
    });
  });
});
