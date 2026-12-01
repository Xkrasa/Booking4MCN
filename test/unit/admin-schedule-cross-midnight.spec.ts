import { isHourWithinBooking, isBookingOccupyingHour } from '@shared/time-interval';

describe('isBookingOccupyingHour — 日期敏感跨午夜排班看板映射逻辑', () => {
  const bookingDate = '2026-08-20';

  describe('普通时段（10:00-13:00）', () => {
    const [start, end] = [10, 13];

    it('当天命中所覆盖的小时，不命中范围外小时', () => {
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 10)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 11)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 12)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 13)).toBe(false);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 9)).toBe(false);
    });

    it('次日不命中任何小时', () => {
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 10)).toBe(false);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 0)).toBe(false);
    });
  });

  describe('跨午夜时段（22:00-次日02:00）', () => {
    const [start, end] = [22, 2];

    it('起始日（2026-08-20）仅命中夜间 22:00 和 23:00，绝不误命中当天早晨 00:00-02:00', () => {
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 22)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 23)).toBe(true);
      // 关键防倒错验证：当天早晨 00:00 和 01:00 必须返回 false
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 0)).toBe(false);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-20', 1)).toBe(false);
    });

    it('次日（2026-08-21）精确命中清晨 00:00 和 01:00，不命中 02:00 之后的时段', () => {
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 0)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 1)).toBe(true);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 2)).toBe(false);
      expect(isBookingOccupyingHour(bookingDate, start, end, '2026-08-21', 22)).toBe(false);
    });
  });
});

describe('isHourWithinBooking — 排班看板跨午夜命中逻辑', () => {
  describe('普通时段（endHour > startHour）', () => {
    const [start, end] = [10, 13]; // 10:00-13:00

    it('命中所覆盖的整点小时', () => {
      expect(isHourWithinBooking(start, end, 10)).toBe(true);
      expect(isHourWithinBooking(start, end, 11)).toBe(true);
      expect(isHourWithinBooking(start, end, 12)).toBe(true);
    });

    it('不命中结束边界与范围外小时', () => {
      expect(isHourWithinBooking(start, end, 13)).toBe(false); // 13:00 起已不属于本时段
      expect(isHourWithinBooking(start, end, 9)).toBe(false);
      expect(isHourWithinBooking(start, end, 23)).toBe(false);
    });
  });

  describe('跨午夜时段（endHour <= startHour）', () => {
    const [start, end] = [22, 2]; // 22:00-次日02:00

    it('命中原日与次日凌晨的整点小时', () => {
      expect(isHourWithinBooking(start, end, 22)).toBe(true);
      expect(isHourWithinBooking(start, end, 23)).toBe(true);
      expect(isHourWithinBooking(start, end, 0)).toBe(true);
      expect(isHourWithinBooking(start, end, 1)).toBe(true);
    });

    it('不命中时段之外的整点小时', () => {
      expect(isHourWithinBooking(start, end, 2)).toBe(false); // 次日02:00 结束
      expect(isHourWithinBooking(start, end, 21)).toBe(false);
      expect(isHourWithinBooking(start, end, 12)).toBe(false);
    });
  });

  describe('边界情况', () => {
    it('整日时段 0:00-00:00（start=0,end=0 -> normEnd=24），覆盖所有小时', () => {
      for (let h = 0; h < 24; h++) {
        expect(isHourWithinBooking(0, 0, h)).toBe(true);
      }
    });

    it('23:00-次日01:00 精确命中 23/0，排除 1', () => {
      expect(isHourWithinBooking(23, 1, 23)).toBe(true);
      expect(isHourWithinBooking(23, 1, 0)).toBe(true);
      expect(isHourWithinBooking(23, 1, 1)).toBe(false);
    });
  });
});
