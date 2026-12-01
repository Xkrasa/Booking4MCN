/**
 * 考勤自动判定（直播时长 vs 预约时长）
 */
import * as dayjsModule from 'dayjs';
import type { Dayjs } from 'dayjs';
// 兼容 ESM/CJS 双模块格式：client 侧无 esModuleInterop，类型层禁止访问 .default
type DayjsFn = (value?: string | number | Date | Dayjs | null | undefined) => Dayjs;
const dayjs: DayjsFn = ((dayjsModule as unknown as { default?: DayjsFn }).default ??
  (dayjsModule as unknown as DayjsFn));

export type AttendanceVerdict = 'on_time' | 'late' | 'breach' | 'no_show';

/**
 * 管理员改考勤入参归一：'absent' 是 attendance_status 词表的值，
 * live 词表（attendance_log.verdict）用 'breach' 表达同一语义、不存 'absent'。
 */
export function normalizeLiveAttendanceVerdict(
  raw: AttendanceVerdict | 'absent',
): AttendanceVerdict {
  return raw === 'absent' ? 'breach' : raw;
}

/**
 * 判定直播预约取消是否构成「爽约/违约」（开播前不足 30 分钟取消）。
 * 规则：若当前时间距离开播起始时间不足 30 分钟（或已过开播起始时间），视为爽约违约。
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param startHour 开始小时 0-23
 * @param nowMs 可选，当前时间戳（用于单测确定性时间注入）
 */
export function isLiveCancelNoShow(
  bookingDate: string,
  startHour: number,
  nowMs?: number,
): boolean {
  const timeStr = `${String(startHour).padStart(2, '0')}:00:00`;
  const slotDate = new Date(`${bookingDate}T${timeStr}+08:00`);
  const slotTimestamp = slotDate.getTime();
  const currentTimestamp = nowMs ?? Date.now();
  const diffMinutes = (slotTimestamp - currentTimestamp) / (60 * 1000);
  return diffMinutes < 30;
}

export interface AttendanceCheckItem {
  sphId: string;
  nickname: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  /** 预约时长（小时，支持跨午夜） */
  bookedHours: number;
  /** 实际有效直播时长（小时，0 表示无记录/无效开播） */
  actualHours: number;
  verdict: AttendanceVerdict;
}

export interface AttendanceCheckRequest {
  /** 考勤判定日期 YYYY-MM-DD，默认昨天（北京时间） */
  date?: string;
}

export interface AttendanceCheckResponse {
  date: string;
  total: number;
  onTime: number;
  late: number;
  breach: number;
  /** 兼容旧字段 */
  noShow?: number;
  /** 本次判定中新增累计的预约数；重复判定会跳过 */
  updated: number;
  items: AttendanceCheckItem[];
  /**
   * 本次判定被**跳过**的原因（未跳过时为 undefined）。
   * `data_not_ready` = 数仓当日数据尚未刷入；`next_day_data_not_ready` = 当日存在
   * 跨午夜预约、但次日分区尚未刷入（决策2A，2026-10-09）。两种都本轮不写任何
   * verdict，等下一次触发重试。
   */
  skippedReason?: 'data_not_ready' | 'next_day_data_not_ready';
}

/** 封禁违规场次明细（仅管理员封禁明细接口下发，普通预警链路不携带） */
export interface LiveBanViolation {
  /** 对应预约 id（豁免操作按它定位考勤行） */
  bookingId: string;
  /** 违约发生日期 YYYY-MM-DD */
  bookingDate: string;
  startHour: number;
  endHour: number;
  /** 考勤判定：breach / no_show / absent / late */
  verdict: string;
  operatorName: string;
  /** 该场是否已被管理员豁免（#5：豁免不计入封禁累计，但记录保留） */
  waived?: boolean;
  /** 豁免原因（豁免时必填） */
  waiveReason?: string | null;
  /** 管理员人工标注的迟到/违约原因（#15，选填） */
  reason?: string | null;
}

export interface LiveBannedStreamerItem {
  sphId: string;
  nickname: string;
  operatorName?: string;
  /** 封禁类型：monthly_auto (自然月阶梯封禁) | permanent_manual (管理员手动永久封禁) */
  banType: 'monthly_auto' | 'permanent_manual';
  /** 触发封禁的自然月 YYYY-MM */
  month?: string;
  /** 达到阶梯阈值的违约发生日 YYYY-MM-DD（封禁起算日） */
  triggerDate?: string;
  /** 封禁天数（自然月阶梯：7/14/30） */
  banDays?: number;
  breachCount: number;
  lateCount: number;
  banScore: number;
  banReason: string;
  /** 封禁或违约发生时间 */
  bannedAt?: string;
  /** 自动解封恢复时间 */
  autoUnbanDate?: string;
  id?: string;
  /** 触发月违规场次明细（月阶梯封禁项专用） */
  violations?: LiveBanViolation[];
}

/** 直播自然月阶梯封禁：月折算违约分 → 封禁天数（从达到阈值当天起算） */
export function resolveMonthlyBanTier(
  banScore: number,
): { banDays: number; threshold: number; label: string } | null {
  if (banScore >= 5) return { banDays: 30, threshold: 5, label: '封禁30天' };
  if (banScore >= 4) return { banDays: 14, threshold: 4, label: '封禁14天' };
  if (banScore >= 2) return { banDays: 7, threshold: 2, label: '封禁7天' };
  return null;
}

/** 豁免记录唯一键（同一次触发解除后不再重复生效） */
export function liveBanExemptionKey(
  month: string,
  banDays: number,
): string {
  return `${month}:${banDays}`;
}

export interface MonthlyBanRecordInput {
  /** 违约发生日期 YYYY-MM-DD */
  date: string;
  verdict: string;
  /** 该场已被管理员豁免：记录保留但不计入折算分 */
  waived?: boolean;
}

export interface ActiveMonthlyBan {
  /** 自然月 YYYY-MM */
  month: string;
  /** 达到阶梯阈值的违约发生日 YYYY-MM-DD（封禁起算日） */
  triggerDate: string;
  banScore: number;
  breachCount: number;
  lateCount: number;
  banDays: number;
  /** 自动解封日期（triggerDate + banDays，跨月不解封） */
  unbanDate: string;
}

/** 单个月份的阶梯汇总（含未达阈值 / 已过期 / 已被整人解封的月份） */
export interface MonthlyBanSummary {
  /** 自然月 YYYY-MM */
  month: string;
  /** 未豁免违约数 */
  breachCount: number;
  /** 未豁免迟到数 */
  lateCount: number;
  /** 月折算分 = 违约数 + floor(迟到数/2) */
  banScore: number;
  /** 命中的档位天数；未达阈值 null */
  banDays: number | null;
  /** 命中档位对应的阈值分；未达阈值 null */
  threshold: number | null;
  /** 起算日（当月首次达该档阈值那天）；未达阈值 null */
  triggerDate: string | null;
  /** 到期日（起算日 + 档位天数）；未达阈值 null */
  unbanDate: string | null;
  /** 是否当前生效（达阈值 + 未到期 + 未被整人解封） */
  active: boolean;
  /** 该月该档已被管理员整人解封（豁免键 `月:天数` 命中） */
  exempted: boolean;
}

/* ============================================================
 * 主播履约台账（管理端：按主播查全部违约场次与按月折算）
 * ============================================================ */

/** 台账里的单场记录（含已豁免场次——记录永久保留，豁免只是不计分） */
export interface StreamerLedgerRecord {
  bookingId: string;
  /** 违约发生日 YYYY-MM-DD */
  bookingDate: string;
  startHour: number;
  endHour: number;
  /** 判定：breach / no_show / late（台账只列非守约场次） */
  verdict: string;
  /** 管理员标注的人工原因（#15，这场为何违约/迟到） */
  reason: string | null;
  waived: boolean;
  waivedBy: string | null;
  waiveReason: string | null;
  waiveImageUrl: string | null;
  waivedAt: string | null;
  /** 是否计入当月折算（= 未豁免 且 verdict 属违约/迟到） */
  counted: boolean;
  /** 是否为该月生效封禁的触发场次（起算日那天） */
  isTrigger: boolean;
}

export interface StreamerLedgerResponse {
  /** 是否命中该主播（无任何违约记录时仍可能命中——用于区分「查无此人」与「此人干净」） */
  found: boolean;
  nickname: string;
  sphId: string;
  /** 当前是否处于生效封禁（月阶梯或手动永久） */
  banned: boolean;
  /** 当前封禁的可读描述（未封禁为空串） */
  bannedLabel: string;
  /** 全历史未豁免违约数 / 迟到数 */
  totalBreach: number;
  totalLate: number;
  /** 当前自然月（北京时间）的折算分 */
  currentMonthScore: number;
  /** 按月汇总（倒序：最近的月份在前） */
  months: MonthlyBanSummary[];
  /** 场次明细（倒序：最近的场次在前，最多 300 条） */
  records: StreamerLedgerRecord[];
}

/** 取某日期所在自然月 YYYY-MM（非法日期返回 null） */
export function getMonthKeyOfDate(dateStr: string): string | null {
  const d = dayjs(dateStr);
  if (!d.isValid() || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  return dateStr.slice(0, 7);
}

/** 取封禁回溯窗口起点：上月 1 号（上月触发的最长 30 天封禁仍可能生效） */
export function getMonthlyBanRangeStart(today: string): string {
  return dayjs(today).subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
}

/**
 * 按自然月聚合违约记录，计算当前仍在生效的阶梯封禁。
 * - 月折算分 = 违约数 + floor(迟到数/2)；≥2 尝7天、≥4 尝14天、≥5 尝30天；
 * - 封禁自「当月累计折算分首次达到对应阈值的那天」起算，跨月不解封；
 * - 已过解封日期或命中豁免键（month:banDays）的月不生效；
 * - 违约记录本身永久保留，封禁解除不消除记录。
 */
export function computeMonthlyBanSummaries(
  records: MonthlyBanRecordInput[],
  today: string,
  exemptedKeys: Set<string>,
): MonthlyBanSummary[] {
  const months = new Map<
    string,
    { records: MonthlyBanRecordInput[]; breachCount: number; lateCount: number }
  >();
  for (const r of records) {
    if (r.waived) continue;
    const month = getMonthKeyOfDate(r.date);
    if (!month) continue;
    const cur =
      months.get(month) ??
      { records: [], breachCount: 0, lateCount: 0 };
    if (
      r.verdict === 'breach' ||
      r.verdict === 'no_show' ||
      r.verdict === 'absent'
    ) {
      cur.breachCount += 1;
    } else if (r.verdict === 'late') {
      cur.lateCount += 1;
    }
    cur.records.push(r);
    months.set(month, cur);
  }

  const summaries: MonthlyBanSummary[] = [];
  for (const [month, data] of months) {
    const banScore =
      data.breachCount + Math.floor(data.lateCount / 2);
    const tier = resolveMonthlyBanTier(banScore);
    if (!tier) {
      summaries.push({
        month,
        breachCount: data.breachCount,
        lateCount: data.lateCount,
        banScore,
        banDays: null,
        threshold: null,
        triggerDate: null,
        unbanDate: null,
        active: false,
        exempted: false,
      });
      continue;
    }

    // 累计折算分首次达到阈值的日期 = 封禁起算日（当月内按日期升序累计）
    const sorted = [...data.records].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
    );
    let cumBreach = 0;
    let cumLate = 0;
    let triggerDate = sorted[0]?.date ?? '';
    for (const r of sorted) {
      if (
        r.verdict === 'breach' ||
        r.verdict === 'no_show' ||
        r.verdict === 'absent'
      ) {
        cumBreach += 1;
      } else if (r.verdict === 'late') {
        cumLate += 1;
      }
      const cumScore = cumBreach + Math.floor(cumLate / 2);
      if (cumScore >= tier.threshold) {
        triggerDate = r.date;
        break;
      }
    }

    const unbanDate = dayjs(triggerDate)
      .add(tier.banDays, 'day')
      .format('YYYY-MM-DD');
    const exemptKey = liveBanExemptionKey(month, tier.banDays);
    const exempted = exemptedKeys.has(exemptKey);
    summaries.push({
      month,
      breachCount: data.breachCount,
      lateCount: data.lateCount,
      banScore,
      banDays: tier.banDays,
      threshold: tier.threshold,
      triggerDate,
      unbanDate,
      active: today < unbanDate && !exempted,
      exempted,
    });
  }
  return summaries;
}

/**
 * 按自然月聚合违约记录，计算当前仍在生效的阶梯封禁。
 * - 月折算分 = 违约数 + floor(迟到数/2)；≥2 尝7天、≥4 尝14天、≥5 尝30天；
 * - 封禁自「当月累计折算分首次达到对应阈值的那天」起算，跨月不解封；
 * - 已过解封日期或命中豁免键（month:banDays）的月不生效；
 * - 违约记录本身永久保留，封禁解除不消除记录。
 *
 * 本函数是 `computeMonthlyBanSummaries` 的「仅生效」视图——阶梯口径只在那边写一份，
 * 避免台账（需要全部月份）与封禁列表（只看生效）两处逻辑漂移。
 */
export function computeActiveMonthlyBans(
  records: MonthlyBanRecordInput[],
  today: string,
  exemptedKeys: Set<string>,
): ActiveMonthlyBan[] {
  return computeMonthlyBanSummaries(records, today, exemptedKeys)
    .filter((s) => s.active && s.banDays !== null)
    .map((s) => ({
      month: s.month,
      triggerDate: s.triggerDate as string,
      banScore: s.banScore,
      breachCount: s.breachCount,
      lateCount: s.lateCount,
      banDays: s.banDays as number,
      unbanDate: s.unbanDate as string,
    }));
}

export interface LiveAttendanceUpdateRequest {
  /** 目标判定；只标注人工原因（不改判）时可省略 */
  verdict?: 'on_time' | 'late' | 'breach' | 'absent';
  /** 管理员人工标注的迟到/违约原因（#15，选填；不传 = 不改动现有原因） */
  reason?: string | null;
}

/** 某日已确认直播预约 + 考勤判定记录（管理端「直播考勤」列表） */
export interface LiveAttendanceListItem {
  bookingId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  roomName: string;
  streamerNickname: string;
  streamerSphId: string;
  operatorName: string;
  bookingType: string;
  verdict: AttendanceVerdict | null;
  reason: string | null;
  waived: boolean;
}

export interface LiveAttendanceListResponse {
  date: string;
  items: LiveAttendanceListItem[];
}

/** 排班三色灯：按当场考勤 verdict 判定主播履约状态（正常绿 / 迟到黄 / 违约红） */
export function resolveBookingStatusFromVerdict(
  verdict: string | undefined,
): { status: 'normal' | 'late' | 'breach'; reason: string } {
  if (verdict === 'breach' || verdict === 'no_show' || verdict === 'absent') {
    return { status: 'breach', reason: '当场违约（未取消未播或严重爽约）' };
  }
  if (verdict === 'late') {
    return { status: 'late', reason: '当场迟到（实播不足80%或到岗迟到）' };
  }
  return { status: 'normal', reason: '履约正常（守约良好）' };
}

