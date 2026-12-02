import type { LiveBookingStatus, BookingType } from '@shared/api.interface';

export interface CreateLiveBookingBody {
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId?: string;
  operatorName?: string;
  bookingType: BookingType;
  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链，但不落库、不发通知，
   * 用于发现运营侧会被拦截的问题。非管理员携带此字段无效（忽略，不构成旁路）。
   */
  preview?: boolean;
}

/** 批量预约（多日期 + 同时段/多时段）请求 */
export interface CreateBatchLiveBookingBody {
  roomId: string;
  /** 多个日期 YYYY-MM-DD */
  bookingDates: string[];
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId?: string;
  operatorName?: string;
  bookingType: BookingType;
  /** 支持离散多时段区间 */
  timeSlots?: Array<{ startHour: number; endHour: number }>;
}

/** 批量预约结果：成功几天算几天，冲突日期跳过 */
export interface CreateBatchLiveBookingResponse {
  total: number;
  success: number;
  skipped: number;
  /** 成功项明细 */
  results: Array<{
    bookingDate: string;
    status: LiveBookingStatus;
    message: string;
  }>;
  /** 跳过的日期及原因 */
  skippedDates: Array<{
    bookingDate: string;
    reason: string;
  }>;
}

export interface CreateLiveBookingResponse {
  status: LiveBookingStatus;
  message: string;
  winnerNickname?: string;
  replacedByScore?: number;
  /** 权限预演结果（true 表示本次未落库，message 为预演结论） */
  preview?: boolean;
}

export interface MyLiveBookingItem {
  id: string;
  roomName: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  status: LiveBookingStatus;
  bookingType: BookingType;
  /** 归属运营名（用于确认"自己名下"） */
  operatorName?: string;
  winnerNickname?: string;
  winnerScore?: number;
  /** 取消原因（status=cancelled 时由服务端下发） */
  cancelReason?: string | null;
}

export interface LiveRoomItem {
  id: string;
  name: string;
  floor: string | null;
  tags?: string[];
}

export interface BookingSlotItem {
  id: string;
  /** 预约所属自然日：网格占用判定按「预约在该日期上的实际区段」计算（跨午夜延伸段压次日） */
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  status: LiveBookingStatus;
  bookingType: BookingType;
  compositeScore: number | null;
}

export interface CancelLiveBookingResponse {
  success: boolean;
  message: string;
}

/**
 * 新人/占位 SPH ID：它们**不是**真实主播标识。
 * 数据里 `streamer_sph_id` 会写成这些占位值（新人试播 TRIAL、试播未建档 NEW_STREAMER、
 * 管理员强插 SPH_ADMIN）。它们**绝不能**参与「按 SPH ID 匹配」——
 * 否则会把当天所有新人试播都当成同一个主播。
 */
export const PLACEHOLDER_SPH_IDS = ['TRIAL', 'NEW_STREAMER', 'SPH_ADMIN'] as const;

export function isPlaceholderSphId(sphId?: string | null): boolean {
  const key = (sphId ?? '').trim().toUpperCase();
  return (PLACEHOLDER_SPH_IDS as readonly string[]).includes(key);
}

/**
 * 判断直播预约时段是否已结束（过期不可取消）
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param startHour 开始小时 0-23
 * @param endHour 结束小时 0-24（若 <= startHour 表示跨午夜在次日结束，24 表示当天24点）
 * @param nowMs 当前时间戳（可选，默认当前系统时间）
 */
export function isLiveBookingEnded(
  bookingDate: string,
  startHour: number,
  endHour: number,
  nowMs?: number,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) return false;
  const current = nowMs ? new Date(nowMs) : new Date();

  // 转换为北京时间（UTC+8）
  const isCrossMidnight = endHour <= startHour;
  let endYear: number;
  let endMonth: number;
  let endDay: number;
  let actualEndHour: number;

  const [y, m, d] = bookingDate.split('-').map(Number);

  if (isCrossMidnight) {
    // 次日结束
    const nextDate = new Date(Date.UTC(y, m - 1, d + 1));
    endYear = nextDate.getUTCFullYear();
    endMonth = nextDate.getUTCMonth();
    endDay = nextDate.getUTCDate();
    actualEndHour = endHour;
  } else if (endHour === 24) {
    // 当天 24:00 即次日 00:00
    const nextDate = new Date(Date.UTC(y, m - 1, d + 1));
    endYear = nextDate.getUTCFullYear();
    endMonth = nextDate.getUTCMonth();
    endDay = nextDate.getUTCDate();
    actualEndHour = 0;
  } else {
    endYear = y;
    endMonth = m - 1;
    endDay = d;
    actualEndHour = endHour;
  }

  // 北京时间 ISO 字符串
  const endIso = `${endYear}-${String(endMonth + 1).padStart(2, '0')}-${String(endDay).padStart(2, '0')}T${String(actualEndHour).padStart(2, '0')}:00:00+08:00`;
  const endTime = new Date(endIso).getTime();

  return current.getTime() >= endTime;
}

/**
 * 判断直播时段（按开始小时计）是否已开始（创建侧守卫：进行中/已过不可约）。
 * 跨午夜（endHour <= startHour）以开始小时计，无需特殊处理；
 * 与取消侧 isLiveBookingEnded（按结束时刻）刻意区分。
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param startHour 开始小时 0-23
 * @param nowMs 当前时间戳（可选，默认当前系统时间，单测注入用）
 */
export function isLiveSlotStarted(
  bookingDate: string,
  startHour: number,
  nowMs?: number,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) return false;
  if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) return false;
  const startIso = `${bookingDate}T${String(startHour).padStart(2, '0')}:00:00+08:00`;
  const startTime = new Date(startIso).getTime();
  const current = nowMs ?? Date.now();
  return current >= startTime;
}
