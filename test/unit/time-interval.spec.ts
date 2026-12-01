import {
  durationHours,
  getSurroundingDates,
  isBookingOccupyingHour,
  normalizedEndHour,
} from '@shared/time-interval';

/**
 * 时间区间几何 —— 仅覆盖本模块**新引入**的两个导出。
 * 其余导出（bookingAbsRange / rangesOverlap / getSurroundingDates /
 * getBookingDaySegments / minutesOverlap / isHourWithinBooking /
 * isBookingOccupyingHour）由搬迁前的既有 spec 继续钉住，断言未改。
 */
describe('normalizedEndHour（跨午夜归一）', () => {
  it('普通时段原样返回结束小时', () => {
    expect(normalizedEndHour(10, 13)).toBe(13);
    expect(normalizedEndHour(0, 24)).toBe(24);
  });

  it('结束小时 <= 开始小时视为跨午夜，结束落在次日', () => {
    expect(normalizedEndHour(22, 2)).toBe(26);
    expect(normalizedEndHour(20, 0)).toBe(24);
    // start == end 是满 24 小时的时段，不是零长度
    expect(normalizedEndHour(22, 22)).toBe(46);
  });
});

describe('durationHours（时段时长）', () => {
  it('普通时段为结束减开始', () => {
    expect(durationHours(10, 13)).toBe(3);
    expect(durationHours(0, 24)).toBe(24);
    expect(durationHours(11, 12)).toBe(1);
  });

  it('跨午夜时段为「当日剩余 + 次日已过」之和', () => {
    expect(durationHours(22, 2)).toBe(4);
    expect(durationHours(20, 0)).toBe(4);
    expect(durationHours(23, 1)).toBe(2);
    expect(durationHours(15, 15)).toBe(24);
  });

  it('0-24 与起止相等的全天时段时长一致（24 小时）', () => {
    expect(durationHours(0, 24)).toBe(durationHours(0, 0));
  });
});

describe('getSurroundingDates（非法日期守卫）', () => {
  it('空串/非法日期不抛异常，原样返回三元组', () => {
    expect(() => getSurroundingDates('')).not.toThrow();
    expect(getSurroundingDates('')).toEqual(['', '', '']);
    expect(getSurroundingDates('not-a-date')).toEqual(['not-a-date', 'not-a-date', 'not-a-date']);
  });

  it('合法日期仍正常返回前后相邻日', () => {
    expect(getSurroundingDates('2026-10-27')).toEqual([
      '2026-10-26',
      '2026-10-27',
      '2026-10-28',
    ]);
  });

  it('isBookingOccupyingHour 对非法 targetDate 不抛异常且不命中', () => {
    expect(() =>
      isBookingOccupyingHour('2026-10-27', 20, 22, '', 20),
    ).not.toThrow();
    expect(isBookingOccupyingHour('2026-10-27', 20, 22, '', 20)).toBe(false);
  });
});
