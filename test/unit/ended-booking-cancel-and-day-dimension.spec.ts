import { isLiveBookingEnded } from '@shared/live-booking';
import { isMakeupBookingEnded } from '@shared/makeup-booking';

describe('已过时段禁止取消规则校验', () => {
  describe('isLiveBookingEnded', () => {
    it('过去日期的预约应当判定为已结束', () => {
      // 2026-08-29 的预约，在 2026-09-02 查看，必然已结束
      const mockNow = new Date('2026-09-02T15:00:00+08:00').getTime();
      expect(isLiveBookingEnded('2026-08-29', 16, 19, mockNow)).toBe(true);
      expect(isLiveBookingEnded('2026-08-29', 20, 2, mockNow)).toBe(true); // 跨午夜到 08-30 02:00
    });

    it('未来日期的预约应当判定为未结束', () => {
      const mockNow = new Date('2026-09-02T15:00:00+08:00').getTime();
      expect(isLiveBookingEnded('2026-09-03', 10, 14, mockNow)).toBe(false);
      expect(isLiveBookingEnded('2026-09-05', 18, 22, mockNow)).toBe(false);
    });

    it('当天的预约按具体结束时间精确判定', () => {
      const today = '2026-09-02';
      // 14:30 查看 10:00-14:00 预约 -> 已结束
      const mockNowAfterEnd = new Date('2026-09-02T14:30:00+08:00').getTime();
      expect(isLiveBookingEnded(today, 10, 14, mockNowAfterEnd)).toBe(true);

      // 14:30 查看 14:00-18:00 预约 -> 进行中（未结束）
      expect(isLiveBookingEnded(today, 14, 18, mockNowAfterEnd)).toBe(false);

      // 14:30 查看 18:00-22:00 预约 -> 未开始（未结束）
      expect(isLiveBookingEnded(today, 18, 22, mockNowAfterEnd)).toBe(false);

      // 24:00 结束的预约
      const mockBeforeMidnight = new Date('2026-09-02T23:59:00+08:00').getTime();
      expect(isLiveBookingEnded(today, 20, 24, mockBeforeMidnight)).toBe(false);

      const mockAfterMidnight = new Date('2026-09-03T00:01:00+08:00').getTime();
      expect(isLiveBookingEnded(today, 20, 24, mockAfterMidnight)).toBe(true);
    });

    it('跨午夜预约正确计算到次日结束时刻', () => {
      const today = '2026-09-02';
      // 20:00 到次日 02:00
      const mockDuringNight = new Date('2026-09-03T01:30:00+08:00').getTime();
      expect(isLiveBookingEnded(today, 20, 2, mockDuringNight)).toBe(false);

      const mockAfterNight = new Date('2026-09-03T02:05:00+08:00').getTime();
      expect(isLiveBookingEnded(today, 20, 2, mockAfterNight)).toBe(true);
    });
  });

  describe('isMakeupBookingEnded', () => {
    it('过去日期的妆造预约判定为已结束', () => {
      const mockNow = new Date('2026-09-02T15:00:00+08:00').getTime();
      expect(isMakeupBookingEnded('2026-08-29', 1, mockNow)).toBe(true);
      expect(isMakeupBookingEnded('2026-08-29', 5, mockNow)).toBe(true);
    });

    it('未来日期的妆造预约判定为未结束', () => {
      const mockNow = new Date('2026-09-02T15:00:00+08:00').getTime();
      expect(isMakeupBookingEnded('2026-09-03', 1, mockNow)).toBe(false);
      expect(isMakeupBookingEnded('2026-09-03', 5, mockNow)).toBe(false);
    });

    it('当天妆造预约按档位结束时间判定', () => {
      const today = '2026-09-02';
      // 第1档 13:00-14:30
      const mockAt1400 = new Date('2026-09-02T14:00:00+08:00').getTime();
      expect(isMakeupBookingEnded(today, 1, mockAt1400)).toBe(false);

      const mockAt1435 = new Date('2026-09-02T14:35:00+08:00').getTime();
      expect(isMakeupBookingEnded(today, 1, mockAt1435)).toBe(true);

      // 第5档 20:10-21:40
      expect(isMakeupBookingEnded(today, 5, mockAt1435)).toBe(false);
    });
  });
});
