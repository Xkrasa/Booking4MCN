/**
 * 时间区间几何 —— 占用的归一、相交与切分。纯函数，零数据库依赖。
 *
 * 本模块不新增业务名词：它同时服务直播（小时区间，可跨午夜）、妆造（固定档位）、
 * 调试（调试档期）与排班看板，因此不借用「时段／档位／档期」中任何一个域名词
 * （见 `CONTEXT.md`：三者不可互换），也不进入词表。函数名里的 `booking` 取「预约」
 * 这个统称，不是某一域的名词。
 *
 * 跨午夜口径：`endHour <= startHour` 表示结束落在次日，**归一表达式**为 `endHour + 24`。
 * 各预约入口已显式拒绝 start==end（等值不再能进入本模块被放大成 24h 占用），
 * 故在合法输入上本口径与 CONTEXT.md「跨午夜指结束小时**小于**开始小时」等价。
 * 该表达式此前在 `server/` 内联 8 处、`shared/` 另 3 处，现只在本模块一处。
 * 注意：「是否为跨午夜」的裸判断（不含 `+24`）仍在若干调用点以局部变量存在
 * （如 `isLiveBookingEnded`、考勤口径），它们各自承载不同语义，未并入本模块。
 */

import { getBeijingDateUtcMs } from '@shared/booking-window';

const MS_PER_DAY = 86400000;

/**
 * 归一化结束小时：跨午夜（endHour <= startHour）时结束在次日。
 * 这是本模块其余函数的共同原语——全仓「跨午夜」只有这一处表达式。
 */
export function normalizedEndHour(startHour: number, endHour: number): number {
  return endHour <= startHour ? endHour + 24 : endHour;
}

/**
 * 时段覆盖的小时数（跨午夜按 24 小时口径累加）。
 * 替换了此前散在 7 处「归一后相减」的内联写法。
 */
export function durationHours(startHour: number, endHour: number): number {
  return normalizedEndHour(startHour, endHour) - startHour;
}

/**
 * 单个「日期 + 小时」的绝对小时数（dayIdx*24 + hour）。
 * 与 `bookingAbsRange` 同源，供只需要一个点（而不是区间）的调用方使用，
 * 免得再写一遍 `dayIdx*24 + hour`。
 */
export function absHourOf(date: string, hour: number): number {
  const dayIdx = Math.floor(getBeijingDateUtcMs(date) / MS_PER_DAY);
  return dayIdx * 24 + hour;
}

/** 归一化为绝对小时数（dayIdx*24 + hour），跨夜 endHour<=start 时结束在次日 */
export function bookingAbsRange(
  date: string,
  startHour: number,
  endHour: number,
): [number, number] {
  const dayIdx = Math.floor(getBeijingDateUtcMs(date) / MS_PER_DAY);
  const start = dayIdx * 24 + startHour;
  const end = dayIdx * 24 + normalizedEndHour(startHour, endHour);
  return [start, end];
}

/** 判断两个绝对小时数区间 [start, end) 是否发生重叠 */
export function rangesOverlap(a: [number, number], b: [number, number]): boolean {
  return Math.max(a[0], b[0]) < Math.min(a[1], b[1]);
}

/** 获取目标日期及前后相邻日期 [date-1, date, date+1] 用于跨日碰撞检索 */
export function getSurroundingDates(date: string): [string, string, string] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [date, date, date];
  const t = new Date(`${date}T00:00:00Z`).getTime();
  const prev = new Date(t - MS_PER_DAY).toISOString().slice(0, 10);
  const next = new Date(t + MS_PER_DAY).toISOString().slice(0, 10);
  return [prev, date, next];
}

/**
 * 把一次占用（小时粒度，支持跨午夜）拆分为按日的分钟区段，
 * 用于逐日与维保时段做重叠判定。
 * 例：D 日 20:00-02:00 -> [{D, 1200-1440}, {D+1, 0-120}]
 */
export function getBookingDaySegments(
  bookingDate: string,
  startHour: number,
  endHour: number,
): Array<{ date: string; startMinute: number; endMinute: number }> {
  const crossMidnight = endHour <= startHour;
  const firstEnd = crossMidnight ? 1440 : endHour * 60;
  const segments = [{ date: bookingDate, startMinute: startHour * 60, endMinute: firstEnd }];
  if (crossMidnight) {
    // 次日日期：由调用方传入的 bookingDate 直接 +1 天（YYYY-MM-DD 算术）
    const next = new Date(`${bookingDate}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    segments.push({
      date: next.toISOString().slice(0, 10),
      startMinute: 0,
      endMinute: endHour * 60,
    });
  }
  return segments;
}

/**
 * 两个 [start, end) 半开区间之间的**间隔分钟数**：相交（端点相接也视为相接）返回 0，
 * 否则取各自的端点差。用于「离这场直播多近」这类邻近判定（调试档期优先，ADR-0022）。
 */
export function intervalDistanceMinutes(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): number {
  if (minutesOverlap(aStart, aEnd, bStart, bEnd)) return 0;
  if (aEnd <= bStart) return bStart - aEnd;
  return aStart - bEnd;
}

/** 两个 [start, end) 半开区间是否重叠（分钟粒度） */
export function minutesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * 判断小时 h（0-23，看板纵轴整点）是否落在某占用时段内。
 * 支持跨午夜（endHour <= startHour，如 22:00-02:00）：此时把
 * 时段归一为 [startHour, endHour+24)，并将处于次日的小时 h（h < startHour）
 * 映射为 h+24 后比较，从而让 22/23/0/1 时段的单元格都能正确命中。
 */
export function isHourWithinBooking(
  startHour: number,
  endHour: number,
  hour: number,
): boolean {
  const normEnd = normalizedEndHour(startHour, endHour);
  const cur = hour >= startHour ? hour : hour + 24;
  return cur >= startHour && cur < normEnd;
}

/**
 * 精确判定某条占用在目标日期 targetDate 的 targetHour 是否处于占用状态。
 * 支持普通时段、跨午夜时段在起始日 [startHour, 24) 与跨入次日 [0, endHour) 的正确划分。
 */
export function isBookingOccupyingHour(
  bookingDate: string,
  startHour: number,
  endHour: number,
  targetDate: string,
  targetHour: number,
): boolean {
  if (bookingDate === targetDate) {
    if (endHour > startHour) {
      return targetHour >= startHour && targetHour < endHour;
    }
    // 跨午夜：在起始日当天占据 [startHour, 24)
    return targetHour >= startHour && targetHour < 24;
  }
  // 检查是否为前一天的跨午夜占用延伸到 targetDate 的 [0, endHour)
  const [prevDate] = getSurroundingDates(targetDate);
  if (bookingDate === prevDate && endHour <= startHour) {
    return targetHour >= 0 && targetHour < endHour;
  }
  return false;
}
