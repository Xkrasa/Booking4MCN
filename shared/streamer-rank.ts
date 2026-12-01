import { getBeijingDateStr, isValidDateStr, shiftDateStr } from '@shared/booking-window';

/**
 * 主播周期榜（日 / 月 / 年 × 流水 / 时长）的口径。
 *
 * 与既有「主播周流水排名」（`GET /api/admin/dashboard/weekly-revenue`）**刻意分离**：
 * 周榜只统计「本周有有效预约的主播」、且在数仓不可用时用「月流水 ÷ 4」折算。周期榜是
 * 全量数仓口径、绝不折算。两套口径共用端点或共用响应名，早晚会有人把估算值当成真榜。
 *
 * 区间一律**自然周期**：日 = 当天，周 = 周一至周日，月 = 自然月，年 = 自然年。翻页不引入
 * 第二种参数：客户端把「目标期内的任意一天」当 anchor 传回来即可。
 */

export type StreamerRankDimension = 'day' | 'week' | 'month' | 'year';
export type StreamerRankMetric = 'revenue' | 'duration';

export const STREAMER_RANK_DIMENSION_LABELS: Record<StreamerRankDimension, string> = {
  day: '日',
  week: '周',
  month: '月',
  year: '年',
};

/** 界面按需求暴露日 / 月 / 年；周维度保留在接口，不影响既有自然周推导。 */
export const STREAMER_RANK_UI_DIMENSIONS: readonly StreamerRankDimension[] = [
  'day',
  'month',
  'year',
];

export const STREAMER_RANK_METRIC_LABELS: Record<StreamerRankMetric, string> = {
  revenue: '流水',
  duration: '时长',
};

export interface StreamerRankItem {
  sphId: string;
  nickname: string;
  rank: number;
  /** 区间内流水合计（元）；null = 该主播在区间内没有数仓记录 */
  revenue: number | null;
  /** 区间内有效开播时长合计（小时）；null 含义同 revenue */
  duration: number | null;
}

export interface StreamerRankResponse {
  dimension: StreamerRankDimension;
  metric: StreamerRankMetric;
  /** 统计区间（YYYY-MM-DD，含端点） */
  periodStart: string;
  periodEnd: string;
  /** 全量数仓口径：不按「本期是否有预约」过滤（与周榜不同） */
  scope: 'all_warehouse';
  items: StreamerRankItem[];
  /** 数仓口径时刻（查询发起的北京时间） */
  metricAsOf: string;
  /** 已结算到的日期（含）：早于它的日期视为定稿（数仓 T+1） */
  settledThrough: string;
  /** 区间含今天或未来 → 当日未结算，排名可能变动 */
  isPartial: boolean;
  /** 数仓不可用：items 为空，页面必须显示「数据源不可用」而不是「没人直播」 */
  degraded: boolean;
}

/**
 * 响应体形状守卫：会话过期时网关可能返回 HTML 字符串（axios 不报错），
 * 防止页面读取 `data.items.length` 时崩溃。
 */
export function isStreamerRankResponse(value: unknown): value is StreamerRankResponse {
  const body = value as Partial<StreamerRankResponse> | null;
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray(body.items) &&
    typeof body.periodStart === 'string' &&
    typeof body.periodEnd === 'string' &&
    typeof body.settledThrough === 'string' &&
    typeof body.isPartial === 'boolean' &&
    typeof body.degraded === 'boolean'
  );
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** 把 anchor 归一到一个合法日期；非法或缺省时回退到北京时间今天 */
export function normalizeAnchor(anchor?: string | null, today = getBeijingDateStr()): string {
  // 只校验形状会让 2026-13-40 这类值穿透到区间推导里（进而落到 SQL 的日期比较上）
  if (!anchor || !isValidDateStr(anchor)) return today;
  return anchor;
}

/**
 * 区间推导。`anchor` 只需落在目标期内——这正是翻页的实现方式（不需要第二套偏移参数）。
 *
 * 边界由自然月/自然年算术决定，`shiftDateStr` 已处理跨月与闰年：
 * 月末 31 号所在月 → 该月最后一天（如 2 月 28/29），年末 → 12-31。
 */
export function resolveStreamerRankPeriod(
  dimension: StreamerRankDimension,
  anchor?: string | null,
  today = getBeijingDateStr(),
): { periodStart: string; periodEnd: string } {
  const date = normalizeAnchor(anchor, today);
  if (dimension === 'day') return { periodStart: date, periodEnd: date };

  if (dimension === 'week') {
    // 自然周：周一为起点（与既有周榜同口径）。getUTCDay: 0=周日
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const sinceMonday = weekday === 0 ? 6 : weekday - 1;
    const periodStart = shiftDateStr(date, -sinceMonday);
    return { periodStart, periodEnd: shiftDateStr(periodStart, 6) };
  }

  if (dimension === 'month') {
    const periodStart = `${date.slice(0, 7)}-01`;
    // 下月 1 号往前一天 = 本月最后一天（含闰年 2 月）
    const nextMonthFirst = shiftDateStr(periodStart, 32).slice(0, 7) + '-01';
    return { periodStart, periodEnd: shiftDateStr(nextMonthFirst, -1) };
  }

  const year = date.slice(0, 4);
  return { periodStart: `${year}-01-01`, periodEnd: `${year}-12-31` };
}

/**
 * 上一期 / 下一期的 anchor（取目标期内的同一天，越界则钳到月末）。
 * 例：2026-03-31 往前一个月 → 2026-02-28（闰年 29），而不是非法的 2026-02-31。
 */
export function shiftStreamerRankPeriod(
  dimension: StreamerRankDimension,
  anchor: string,
  delta: -1 | 1,
): string {
  const safeAnchor = normalizeAnchor(anchor);
  const { periodStart } = resolveStreamerRankPeriod(dimension, safeAnchor);

  if (dimension === 'day') return shiftDateStr(periodStart, delta);

  // 周：整周平移；anchor 落在目标周内即可，不需要额外参数
  if (dimension === 'week') return shiftDateStr(periodStart, delta * 7);

  if (dimension === 'month') {
    const year = Number(periodStart.slice(0, 4));
    const month = Number(periodStart.slice(5, 7)); // 1-12
    const targetIndex = month - 1 + delta; // 0-based，可跨年
    const targetYear = year + Math.floor(targetIndex / 12);
    const targetMonth = ((targetIndex % 12) + 12) % 12; // 0-11
    const targetFirst = `${targetYear}-${pad(targetMonth + 1)}-01`;
    const targetLast = shiftDateStr(`${shiftDateStr(targetFirst, 31).slice(0, 7)}-01`, -1);
    // 保留 anchor 的「日」，超出目标月长度则钳到该月最后一天
    const day = Number(safeAnchor.slice(8, 10));
    const clamped = Math.min(day, Number(targetLast.slice(8, 10)));
    return `${targetFirst.slice(0, 7)}-${pad(clamped)}`;
  }

  const year = Number(periodStart.slice(0, 4)) + delta;
  const monthDay = safeAnchor.slice(4);
  // 2 月 29 日 → 平年 2 月 28 日
  const candidate = `${year}${monthDay}`;
  const feb29 = candidate.endsWith('-02-29');
  if (feb29) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    if (!isLeap) return `${year}-02-28`;
  }
  return candidate;
}

/** 结算口径：数仓 T+1，今天及未来都不算定稿 */
export function resolveSettlement(
  periodEnd: string,
  today = getBeijingDateStr(),
): { settledThrough: string; isPartial: boolean } {
  return {
    settledThrough: shiftDateStr(today, -1),
    isPartial: periodEnd >= today,
  };
}
