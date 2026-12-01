import {
  isFridayOverrideWindow,
  isMakeupOverrideWindow,
  getCurrentWeekMonday,
  getNextWeekMonday,
  isNextWeekOpen,
  isDateBookable,
  isBeijingFriday,
  getBeijingDateStr,
  getBeijingDateUtcMs,
  isBeijingDatePast,
  isBeijingDateToday,
} from '@shared/booking-window';

/**
 * 预约窗口边界测试：
 * - 周五让步窗口（直播间 16:00-20:00 / 化妆间 17:00-21:00）临界时间点
 * - 本周/下周开放边界
 * - 周一推算（跨月场景）
 */
describe('预约开放窗口 — 周五让步窗口与周一推算边界', () => {
  // 2026-08-21 是周五（北京时间）
  // 构造北京时间为某时刻的 Date：UTC = 北京时间 - 8h
  const beijing = (dateStr: string, hour: number, min = 0, sec = 0) =>
    new Date(
      Date.UTC(
        Number(dateStr.slice(0, 4)),
        Number(dateStr.slice(5, 7)) - 1,
        Number(dateStr.slice(8, 10)),
        hour - 8,
        min,
        sec,
      ),
    );

  it('直播间让步窗口：周五 15:59:59 未开放，16:00:00 开放，19:59:59 开放，20:00:00 关闭', () => {
    expect(isFridayOverrideWindow(beijing('2026-08-21', 15, 59, 59))).toBe(false);
    expect(isFridayOverrideWindow(beijing('2026-08-21', 16, 0, 0))).toBe(true);
    expect(isFridayOverrideWindow(beijing('2026-08-21', 19, 59, 59))).toBe(true);
    expect(isFridayOverrideWindow(beijing('2026-08-21', 20, 0, 0))).toBe(false);
  });

  it('化妆间让步窗口：周五 16:59:59 未开放，17:00 开放，20:59:59 开放，21:00 关闭', () => {
    expect(isMakeupOverrideWindow(beijing('2026-08-21', 16, 59, 59))).toBe(false);
    expect(isMakeupOverrideWindow(beijing('2026-08-21', 17, 0, 0))).toBe(true);
    expect(isMakeupOverrideWindow(beijing('2026-08-21', 20, 59, 59))).toBe(true);
    expect(isMakeupOverrideWindow(beijing('2026-08-21', 21, 0, 0))).toBe(false);
  });

  it('非周五不进入让步窗口（即使时段重合）', () => {
    expect(isFridayOverrideWindow(beijing('2026-08-20', 16, 30))).toBe(false); // 周四
    expect(isFridayOverrideWindow(beijing('2026-08-22', 16, 30))).toBe(false); // 周六
    expect(isMakeupOverrideWindow(beijing('2026-08-23', 18, 0))).toBe(false); // 周日
  });

  it('isBeijingFriday 正确判定目标日期是否为周五', () => {
    expect(isBeijingFriday('2026-08-21')).toBe(true); // 周五
    expect(isBeijingFriday('2026-08-20')).toBe(false); // 周四
    expect(isBeijingFriday('2026-08-23')).toBe(false); // 周日
  });

  it('本周周一推算：周日 2026-08-16 → 周一 2026-08-10；周一 2026-08-17 → 当天', () => {
    expect(getCurrentWeekMonday(beijing('2026-08-16', 10))).toBe('2026-08-10');
    expect(getCurrentWeekMonday(beijing('2026-08-17', 10))).toBe('2026-08-17');
    expect(getCurrentWeekMonday(beijing('2026-08-19', 10))).toBe('2026-08-17');
  });

  it('下一周周一推算：周一 2026-08-17 → 下周一 2026-08-24；周日 2026-08-16 → 周一 2026-08-17', () => {
    expect(getNextWeekMonday(beijing('2026-08-17', 10))).toBe('2026-08-24');
    expect(getNextWeekMonday(beijing('2026-08-16', 10))).toBe('2026-08-17');
  });

  it('下一周开放边界：周五 15:59 未开放，16:00 开放，周六全天开放，周一至周四未开放', () => {
    expect(isNextWeekOpen(beijing('2026-08-21', 15, 59))).toBe(false); // 周五 15:59
    expect(isNextWeekOpen(beijing('2026-08-21', 16, 0))).toBe(true); // 周五 16:00
    expect(isNextWeekOpen(beijing('2026-08-22', 10))).toBe(true); // 周六
    expect(isNextWeekOpen(beijing('2026-08-23', 10))).toBe(true); // 周日
    expect(isNextWeekOpen(beijing('2026-08-17', 10))).toBe(false); // 周一
  });

  it('可预约判定：本周始终可约，下一周周五16:00前不可约', () => {
    // 2026-10-19(周一) 视角：本周 10-19~10-25 可约，下周 10-26~11-01 周五前不可约
    const mon = beijing('2026-10-19', 9);
    expect(isDateBookable('2026-10-19', mon)).toBe(true); // 本周一
    expect(isDateBookable('2026-10-25', mon)).toBe(true); // 本周日
    expect(isDateBookable('2026-10-26', mon)).toBe(false); // 下周一周五前不可约
    expect(isDateBookable('2026-10-12', mon)).toBe(false); // 上周不可约
    // 周五 16:00 后：下周可约
    const fri16 = beijing('2026-10-23', 16, 1);
    expect(isDateBookable('2026-10-26', fri16)).toBe(true); // 下周一
    expect(isDateBookable('2026-11-01', fri16)).toBe(true); // 下周日
  });

  it('北京时间日期转换不受宿主机时区影响（含 UTC 负偏移）', () => {
    const utc = beijing('2026-08-21', 0, 30);
    expect(utc.toISOString()).toBe('2026-08-20T16:30:00.000Z');

    const originalTimeZone = process.env.TZ;
    process.env.TZ = 'America/New_York';

    try {
      expect(getBeijingDateStr(utc)).toBe('2026-08-21');
      expect(getCurrentWeekMonday(utc)).toBe('2026-08-17');
      expect(getNextWeekMonday(utc)).toBe('2026-08-24');
      expect(getCurrentWeekMonday(new Date('2026-12-31T20:00:00-05:00'))).toBe('2026-12-28');
      expect(getNextWeekMonday(new Date('2026-12-31T20:00:00-05:00'))).toBe('2027-01-04');
    } finally {
      if (originalTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimeZone;
    }
  });

  it('周窗口跨年时按北京时间正确判定', () => {
    const wednesday = beijing('2026-12-30', 9);
    expect(getCurrentWeekMonday(wednesday)).toBe('2026-12-28');
    expect(getNextWeekMonday(wednesday)).toBe('2027-01-04');

    const fridayAfterOpen = beijing('2027-01-01', 17);
    expect(fridayAfterOpen.toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(isBeijingFriday('2027-01-01')).toBe(true);
    expect(isDateBookable('2027-01-04', fridayAfterOpen)).toBe(true);
    expect(isDateBookable('2027-01-11', fridayAfterOpen)).toBe(false);
  });

  it('拒绝非标准业务日期，避免本地 Date 解析歧义', () => {
    expect(() => getBeijingDateUtcMs('2026-8-1')).toThrow('Invalid Beijing date');
    expect(() => getBeijingDateUtcMs('2026-08-01T00:00:00')).toThrow('Invalid Beijing date');
    expect(getBeijingDateUtcMs('2027-01-01')).toBe(Date.UTC(2027, 0, 1));
  });
});

/** 北京时间自然日判断（2026-09-11 前端日期禁用时区口径修复） */
describe('isBeijingDatePast / isBeijingDateToday — 北京时间自然日', () => {
  // UTC 2026-09-10T20:00 = 北京 2026-09-11 04:00（非东八区浏览器本地日期是 9/10）
  const utcCrossDay = new Date('2026-09-10T20:00:00Z');

  it('北京已跨日但浏览器本地仍是前一天：过去日判定按北京口径', () => {
    expect(isBeijingDatePast('2026-09-10', utcCrossDay)).toBe(true);
    expect(isBeijingDatePast('2026-09-11', utcCrossDay)).toBe(false);
    expect(isBeijingDatePast('2026-09-12', utcCrossDay)).toBe(false);
  });

  it('北京零点边界：前一秒属昨日、零点起属今日', () => {
    const beforeMidnight = new Date('2026-09-10T15:59:59Z'); // 北京 9/10 23:59:59
    const atMidnight = new Date('2026-09-10T16:00:00Z'); // 北京 9/11 00:00:00
    expect(isBeijingDatePast('2026-09-11', beforeMidnight)).toBe(false);
    expect(isBeijingDatePast('2026-09-10', beforeMidnight)).toBe(false);
    expect(isBeijingDatePast('2026-09-10', atMidnight)).toBe(true);
  });

  it('今日判定：北京 9/11 凌晨（UTC 9/10 晚间）仍是 9/11', () => {
    expect(isBeijingDateToday('2026-09-11', utcCrossDay)).toBe(true);
    expect(isBeijingDateToday('2026-09-10', utcCrossDay)).toBe(false);
    expect(isBeijingDateToday('2026-09-12', utcCrossDay)).toBe(false);
  });
});
