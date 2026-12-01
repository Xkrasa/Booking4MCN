/**
 * 大屏的展示格式化与聚合（单源）。
 *
 * 为什么抽出来：`formatHour` 在格子与抽屉里各抄了一份、`money` 更甚——两份实现容易漂移
 * （一处带 `¥`、一处不带）。同名字段在两个面显示成两种样子，是最容易让人不信任数据的差异。
 *
 * 无数据必须显示「—」而不是 0：数仓当天还没结算时是 `null`，不是「今天没赚钱」
 * （AGENTS.md 与 CONTEXT.md 对「缺数据 vs 零」的同一立场）。
 */

import type { BookingType } from '@shared/api.interface';
import type { LiveWallRoom } from '@shared/live-wall';
import { formatHour } from '@/lib/format';

export { formatHour };

/**
 * 金额。
 *
 * `withCurrency` 显式写在调用点，而不是靠两份实现各自决定。
 */
export function formatMoney(
  value: number | null | undefined,
  withCurrency = false,
): string {
  if (value === null || value === undefined) return '—';
  return withCurrency ? `¥${value.toLocaleString()}` : value.toLocaleString();
}

/**
 * 特殊预约类型的简短标签；常规直播（streamer）返回 null，保持画面零噪点。
 */
export function formatSpecialBookingType(
  type: BookingType,
): { label: string; family: 'type-trial' | 'neutral' } | null {
  switch (type) {
    case 'trial':
      return { label: '试播', family: 'type-trial' };
    case 'debug':
      return { label: '彩排', family: 'neutral' };
    default:
      return null;
  }
}

/**
 * 汇总当前在播房间的今日流水（按 streamerSphId 去重，遵循「主播 × 日期」数仓粒度）。
 *
 * 数仓降级或全部在播主播今日均无记录时返回 null（展示为「—」而非 0）。
 */
export function sumOccupiedRevenue(
  rooms: LiveWallRoom[],
  metricsDegraded: boolean,
): number | null {
  if (metricsDegraded) return null;
  const seen = new Set<string>();
  let total = 0;
  let hasAny = false;
  for (const room of rooms) {
    if (!room.booking || room.bookingStatus !== 'confirmed') continue;
    const revenue = room.todayMetric?.revenue;
    if (revenue === null || revenue === undefined) continue;
    if (seen.has(room.booking.streamerSphId)) continue;
    seen.add(room.booking.streamerSphId);
    total += revenue;
    hasAny = true;
  }
  return hasAny ? total : null;
}
