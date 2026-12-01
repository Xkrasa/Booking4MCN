/**
 * 预约业务时间窗口规则（服务端与前端共用）
 *
 * 1. 撞档让步窗口：周五 16:00 - 20:00（北京时间）。只有在该窗口内提交的预约，
 *    遇到撞档才允许按评分让步替换；其余时间先到先得（已占用即拒绝）。
 * 2. 预约开放窗口：本周（周一至周日）始终可约；每周五 16:00 额外开放「下一周」
 *    （下周一至周日）的预约，开放前下一周尚不可约。
 */

/** 将业务层唯一的日期格式（YYYY-MM-DD）解析为北京时间零点的 UTC 毫秒数。 */
export function getBeijingDateUtcMs(dateStr: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) throw new Error(`Invalid Beijing date: ${dateStr}`);

  const [, year, month, day] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(day));
}

export function getBeijingWeekday(d = new Date()): number {
  // UTC+8 后取"北京时间"的日期部分，再映射到 weekday
  const beijingMs = d.getTime() + 8 * 3600000;
  const beijing = new Date(beijingMs);
  return new Date(
    beijing.getUTCFullYear(),
    beijing.getUTCMonth(),
    beijing.getUTCDate(),
  ).getDay();
}

/** 当前北京时间（0-23 小时） */
export function getBeijingHour(d = new Date()): number {
  const beijing = new Date(d.getTime() + 8 * 3600000);
  return beijing.getUTCHours();
}

/** 当前北京时间（YYYY-MM-DD） */
export function getBeijingDateStr(d = new Date()): string {
  const beijing = new Date(d.getTime() + 8 * 3600000);
  const y = beijing.getUTCFullYear();
  const m = String(beijing.getUTCMonth() + 1).padStart(2, '0');
  const day = String(beijing.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 目标日期（YYYY-MM-DD）是否早于北京时间的今日（过去日不可选，字典序比较） */
export function isBeijingDatePast(dateStr: string, d = new Date()): boolean {
  return dateStr < getBeijingDateStr(d);
}

/** 目标日期（YYYY-MM-DD）是否为北京时间的今日 */
export function isBeijingDateToday(dateStr: string, d = new Date()): boolean {
  return dateStr === getBeijingDateStr(d);
}

/** 是否为合法的业务日期（YYYY-MM-DD 且为真实存在的日历日期） */
export function isValidDateStr(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dateStr)) return false;
  // 日历校验：2026-02-30 这类「格式合法但不存在」的日期须在此拒绝——
  // 一路透传会在 PG date 列炸成 500（22008），冲突检测窗口还会按归一后的错误日期计算
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}


/**
 * 日期偏移 N 天（N 可负），返回 YYYY-MM-DD。
 * 以 UTC 锚定（T00:00:00Z），日期算术与字符串日期一一对应；
 * 若改用 +08:00 锚定，UTC 日期会落在前一天，偏移结果整体少 1 天。
 */
export function shiftDateStr(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 参考日期所在月的「上一个自然月」月份（YYYY-MM）与起止日期（含端点） */
export function getLastNaturalMonthRange(refDate: string): {
  month: string;
  start: string;
  end: string;
} {
  const year = Number(refDate.slice(0, 4));
  const month = Number(refDate.slice(5, 7));
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const key = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
  return {
    month: key,
    start: `${key}-01`,
    end: shiftDateStr(`${year}-${String(month).padStart(2, '0')}-01`, -1),
  };
}

export function isFridayOverrideWindow(d = new Date()): boolean {
  if (getBeijingWeekday(d) !== 5) return false;
  const hour = getBeijingHour(d);
  return hour >= 16 && hour < 20;
}

/** 当前北京时间是否处于「周五 17:00 - 21:00」让步窗口内（化妆间预约） */
export function isMakeupOverrideWindow(d = new Date()): boolean {
  if (getBeijingWeekday(d) !== 5) return false;
  const hour = getBeijingHour(d);
  return hour >= 17 && hour < 21;
}

/** 目标预约日期 YYYY-MM-DD（北京时间）是否为周五 */
export function isBeijingFriday(dateStr: string): boolean {
  return new Date(getBeijingDateUtcMs(dateStr)).getUTCDay() === 5;
}

/**
 * 计算「本周」的周一日期（YYYY-MM-DD）。
 * 周一 → 当天，周二 → 前一天 ... 周日 → 前 6 天。
 */
export function getCurrentWeekMonday(d = new Date()): string {
  const weekday = getBeijingWeekday(d);
  // weekday: 周一=1, 周日=0 → 周一的偏移为 -(weekday-1)，周日取 -(6)
  const diff = weekday === 0 ? 6 : weekday - 1;
  const beijingUtcMidnight = getBeijingDateUtcMs(getBeijingDateStr(d));
  const mondayUtcMidnight = beijingUtcMidnight - diff * 86400000;
  const monday = new Date(mondayUtcMidnight - 8 * 3600000);
  return getBeijingDateStr(monday);
}

/**
 * 计算「下一周」的周一日期（YYYY-MM-DD）。
 * 始终返回下一个周一：周一 → 下下周一（+7），周二 → +6 ... 周日 → +1。
 */
export function getNextWeekMonday(d = new Date()): string {
  const weekday = getBeijingWeekday(d);
  let daysUntilNextMonday = (8 - weekday) % 7;
  if (daysUntilNextMonday === 0) daysUntilNextMonday = 7;
  const beijingUtcMidnight = getBeijingDateUtcMs(getBeijingDateStr(d));
  const nextMondayUtcMidnight = beijingUtcMidnight + daysUntilNextMonday * 86400000;
  const nextMonday = new Date(nextMondayUtcMidnight - 8 * 3600000);
  return getBeijingDateStr(nextMonday);
}

/** 下一周预约是否已开放（当前北京时间 >= 本周五 16:00） */
export function isNextWeekOpen(d = new Date()): boolean {
  const weekday = getBeijingWeekday(d);
  const hour = getBeijingHour(d);
  // 周五 16:00 之后（含）开放；周六、周日全天开放
  if (weekday === 5) return hour >= 16;
  if (weekday === 6 || weekday === 0) return true;
  // 周一至周四未到本周五 16:00，未开放
  return false;
}

/** 目标日期 YYYY-MM-DD 是否落在「本周」（周一至周日）内 */
export function isWithinThisWeek(dateStr: string, d = new Date()): boolean {
  const monday = getBeijingDateUtcMs(getCurrentWeekMonday(d));
  const sunday = monday + 6 * 86400000;
  const target = getBeijingDateUtcMs(dateStr);
  return target >= monday && target <= sunday;
}

/**
 * 目标日期 YYYY-MM-DD 是否可预约。
 * 规则：本周（周一至周日）始终可约；下一周仅当周五 16:00 已开放后可约；
 * 更早的周不可约。
 *
 * 这是通用的周滚动口径——妆造、调试与直播的一切业务都走它。
 */
export function isDateBookable(dateStr: string, d = new Date()): boolean {
  if (isWithinThisWeek(dateStr, d)) return true;
  if (isNextWeekOpen(d)) {
    return isWithinNextWeek(dateStr, d);
  }
  return false;
}

/** 目标日期 YYYY-MM-DD 是否落在「下一周」（下周一至周日）内 */
export function isWithinNextWeek(dateStr: string, d = new Date()): boolean {
  const nextMonday = getNextWeekMonday(d);
  const monday = getBeijingDateUtcMs(nextMonday);
  const sunday = monday + 6 * 86400000;
  const target = getBeijingDateUtcMs(dateStr);
  return target >= monday && target <= sunday;
}
