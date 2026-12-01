import {
  isStreamerRankResponse,
  resolveSettlement,
  resolveStreamerRankPeriod,
  shiftStreamerRankPeriod,
  normalizeAnchor,
  STREAMER_RANK_UI_DIMENSIONS,
} from '@shared/streamer-rank';

/**
 * 主播周期榜 —— 区间推导。
 *
 * 覆盖与证伪点：
 *  - 自然周期：日=当天、月=1 号到月末、年=1/1 到 12/31；
 *  - 月末钳制：3-31 往前一个月是 2-28（闰年 2-29），不是非法的 2-31；
 *  - 跨年：1 月往前一个月是去年 12 月；12 月往后一个月是次年 1 月；
 *  - 年翻页遇上闰日 2-29 → 平年回落到 2-28；
 *  - 结算：区间含今天 → isPartial（数仓 T+1），settledThrough = 昨天。
 */

const TODAY = '2026-11-04';

describe('主播周期榜 · 区间推导', () => {
  it('日：区间就是 anchor 当天', () => {
    expect(resolveStreamerRankPeriod('day', '2026-11-04', TODAY)).toEqual({
      periodStart: '2026-11-04',
      periodEnd: '2026-11-04',
    });
  });

  it('月：1 号到月末（31 天 / 30 天 / 闰年 2 月）', () => {
    expect(resolveStreamerRankPeriod('month', '2026-03-18', TODAY)).toEqual({
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
    });
    expect(resolveStreamerRankPeriod('month', '2026-04-30', TODAY)).toEqual({
      periodStart: '2026-04-01',
      periodEnd: '2026-04-30',
    });
    expect(resolveStreamerRankPeriod('month', '2028-02-05', TODAY)).toEqual({
      periodStart: '2028-02-01',
      periodEnd: '2028-02-29',
    });
    expect(resolveStreamerRankPeriod('month', '2027-02-05', TODAY)).toEqual({
      periodStart: '2027-02-01',
      periodEnd: '2027-02-28',
    });
  });

  it('周：周一为起点、周日为终点（与既有周榜同口径）', () => {
    // 2026-11-04 是周三
    expect(resolveStreamerRankPeriod('week', '2026-11-04', TODAY)).toEqual({
      periodStart: '2026-11-02',
      periodEnd: '2026-11-08',
    });
    // 周一当天、周日当天都落在同一周
    expect(resolveStreamerRankPeriod('week', '2026-11-02', TODAY).periodStart).toBe('2026-11-02');
    expect(resolveStreamerRankPeriod('week', '2026-11-08', TODAY)).toEqual({
      periodStart: '2026-11-02',
      periodEnd: '2026-11-08',
    });
    // 跨年周：2027-01-01 是周五，仍属 2026-12-28 那一周
    expect(resolveStreamerRankPeriod('week', '2027-01-01', TODAY)).toEqual({
      periodStart: '2026-12-28',
      periodEnd: '2027-01-03',
    });
  });

  it('年：自然年 1/1–12/31', () => {
    expect(resolveStreamerRankPeriod('year', '2026-07-09', TODAY)).toEqual({
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
    });
  });

  it('anchor 缺省或非法时回退到今天', () => {
    expect(resolveStreamerRankPeriod('day', undefined, TODAY).periodStart).toBe(TODAY);
    expect(normalizeAnchor('2026-13-40', TODAY)).toBe(TODAY);
    expect(resolveStreamerRankPeriod('month', '不是日期', TODAY).periodStart).toBe(
      '2026-11-01',
    );
  });
});

describe('主播周期榜 · 前后翻页', () => {
  it('日：加减一天，跨月跨年', () => {
    expect(shiftStreamerRankPeriod('day', '2026-11-04', -1)).toBe('2026-11-03');
    expect(shiftStreamerRankPeriod('day', '2026-11-01', -1)).toBe('2026-10-31');
    expect(shiftStreamerRankPeriod('day', '2026-12-31', 1)).toBe('2027-01-01');
  });

  it('月：保留日、跨年、月末钳制到目标月最后一天', () => {
    expect(shiftStreamerRankPeriod('month', '2026-11-15', -1)).toBe('2026-10-15');
    expect(shiftStreamerRankPeriod('month', '2026-01-10', -1)).toBe('2025-12-10');
    expect(shiftStreamerRankPeriod('month', '2026-12-10', 1)).toBe('2027-01-10');
    // 3-31 往前 → 2-28（2026 平年）
    expect(shiftStreamerRankPeriod('month', '2026-03-31', -1)).toBe('2026-02-28');
    // 闰年 3-31 往前 → 2-29
    expect(shiftStreamerRankPeriod('month', '2028-03-31', -1)).toBe('2028-02-29');
  });

  it('周：整周平移 7 天', () => {
    expect(shiftStreamerRankPeriod('week', '2026-11-04', -1)).toBe('2026-10-26');
    expect(shiftStreamerRankPeriod('week', '2026-11-04', 1)).toBe('2026-11-09');
  });

  it('年：闰日 2-29 调到平年时回落到 2-28', () => {
    expect(shiftStreamerRankPeriod('year', '2028-02-29', 1)).toBe('2029-02-28');
    expect(shiftStreamerRankPeriod('year', '2026-07-09', -1)).toBe('2025-07-09');
  });

  it('翻页后再解析，区间落在目标期内', () => {
    const previousMonthAnchor = shiftStreamerRankPeriod('month', '2026-01-31', -1);
    expect(resolveStreamerRankPeriod('month', previousMonthAnchor, TODAY)).toEqual({
      periodStart: '2025-12-01',
      periodEnd: '2025-12-31',
    });
  });

  it('脏 anchor 翻页前会先归一化为合法日期，不拼出非法月份或日期', () => {
    for (const dirty of ['2026-13-05', '不是日期', '2026-02-31']) {
      const shiftedYear = shiftStreamerRankPeriod('year', dirty, 1);
      const shiftedMonth = shiftStreamerRankPeriod('month', dirty, -1);
      expect(shiftedYear).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(shiftedYear).not.toContain('-13-');
      expect(shiftedMonth).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe('主播周期榜 · 响应体形状守卫', () => {
  const validRank = {
    dimension: 'month' as const,
    metric: 'revenue' as const,
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    scope: 'all_warehouse' as const,
    items: [],
    metricAsOf: '2026-11-13T10:00:00+08:00',
    settledThrough: '2026-11-12',
    isPartial: true,
    degraded: false,
  };

  it('合法响应通过', () => {
    expect(isStreamerRankResponse(validRank)).toBe(true);
  });

  it('HTML 字符串（登录态失效网关外壳）判为非法', () => {
    expect(isStreamerRankResponse('<!doctype html><html></html>')).toBe(false);
  });

  it('缺 items / items 非数组 / null / undefined 判为非法', () => {
    const { items: _items, ...withoutItems } = validRank;
    expect(isStreamerRankResponse(withoutItems)).toBe(false);
    expect(isStreamerRankResponse({ ...validRank, items: null })).toBe(false);
    expect(isStreamerRankResponse(null)).toBe(false);
    expect(isStreamerRankResponse(undefined)).toBe(false);
  });
});

describe('主播周期榜 · 界面暴露的维度', () => {
  it('界面按需求暴露 日 / 月 / 年，后端保留周维度兼容', () => {
    expect([...STREAMER_RANK_UI_DIMENSIONS]).toEqual(['day', 'month', 'year']);
    expect(STREAMER_RANK_UI_DIMENSIONS).not.toContain('week');
  });
});

describe('主播周期榜 · 结算口径', () => {
  it('区间含今天 → 未结算（数仓 T+1）', () => {
    expect(resolveSettlement('2026-11-04', TODAY)).toEqual({
      settledThrough: '2026-11-03',
      isPartial: true,
    });
    expect(resolveSettlement('2026-11-30', TODAY).isPartial).toBe(true);
  });

  it('本周为未结算、上周已定稿', () => {
    expect(resolveSettlement('2026-11-08', TODAY).isPartial).toBe(true);
    expect(resolveSettlement('2026-11-01', TODAY).isPartial).toBe(false);
  });

  it('区间全为历史 → 已定稿', () => {
    expect(resolveSettlement('2026-10-31', TODAY)).toEqual({
      settledThrough: '2026-11-03',
      isPartial: false,
    });
  });
});
