import {
  shiftDateStr,
  getLastNaturalMonthRange,
  getCurrentWeekMonday,
  getBeijingDateStr,
} from '@shared/booking-window';
import { resolveSnapshotRevenueMonth } from '@shared/streamer-score';

/**
 * 日期偏移与自然月范围：
 * 曾用 `T00:00:00+08:00` 锚定后按 UTC 取日期，导致偏移结果整体少 1 天
 * （月维度结束日变成 10-30、周维度整体左移一天），这里逐条守住正确口径。
 */
describe('shiftDateStr — 日期偏移', () => {
  it('0 偏移返回原日期', () => {
    expect(shiftDateStr('2026-11-04', 0)).toBe('2026-11-04');
  });

  it('跨月末：2026-10-31 +1 = 2026-11-01，2026-11-01 -1 = 2026-10-31', () => {
    expect(shiftDateStr('2026-10-31', 1)).toBe('2026-11-01');
    expect(shiftDateStr('2026-11-01', -1)).toBe('2026-10-31');
  });

  it('跨年：2026-12-31 +1 = 2027-01-01，2026-01-01 -1 = 2025-12-31', () => {
    expect(shiftDateStr('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateStr('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('闰年 2 月：2024-02-28 +1 = 2024-02-29，2024-03-01 -1 = 2024-02-29', () => {
    expect(shiftDateStr('2024-02-28', 1)).toBe('2024-02-29');
    expect(shiftDateStr('2024-03-01', -1)).toBe('2024-02-29');
  });

  it('平年 2 月：2026-03-01 -1 = 2026-02-28', () => {
    expect(shiftDateStr('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('本周周一 +6 落在周日（周维度结束日不再少一天）', () => {
    const monday = getCurrentWeekMonday(new Date('2026-11-04T04:00:00Z'));
    expect(monday).toBe('2026-11-02');
    expect(shiftDateStr(monday, 6)).toBe('2026-11-08');
  });
});

describe('getLastNaturalMonthRange — 上一个自然月', () => {
  it('11 月参考日 → 10 月整月', () => {
    expect(getLastNaturalMonthRange('2026-11-04')).toEqual({
      month: '2026-10',
      start: '2026-10-01',
      end: '2026-10-31',
    });
  });

  it('1 月参考日 → 上一年 12 月整月', () => {
    expect(getLastNaturalMonthRange('2026-01-15')).toEqual({
      month: '2025-12',
      start: '2025-12-01',
      end: '2025-12-31',
    });
  });

  it('3 月参考日 → 平年 2 月 28 日结束', () => {
    expect(getLastNaturalMonthRange('2026-03-01')).toEqual({
      month: '2026-02',
      start: '2026-02-01',
      end: '2026-02-28',
    });
  });

  it('闰年 3 月参考日 → 2 月 29 日结束', () => {
    expect(getLastNaturalMonthRange('2024-03-31')).toEqual({
      month: '2024-02',
      start: '2024-02-01',
      end: '2024-02-29',
    });
  });
});

describe('resolveSnapshotRevenueMonth — 月流水快照月份', () => {
  it('月末同步：北京 10-31 23:00 同步的快照属于 9 月', () => {
    expect(resolveSnapshotRevenueMonth(new Date('2026-10-31T15:00:00Z'))).toBe(
      '2026-09',
    );
  });

  it('月初同步：北京 11-01 05:30 同步的快照属于 10 月', () => {
    expect(resolveSnapshotRevenueMonth(new Date('2026-10-31T21:30:00Z'))).toBe(
      '2026-10',
    );
  });

  it('从未同步：回退今天所在月的上一自然月', () => {
    expect(resolveSnapshotRevenueMonth(null)).toBe(
      getLastNaturalMonthRange(getBeijingDateStr()).month,
    );
  });
});
