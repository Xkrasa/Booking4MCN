import {
  getBeijingDateStr,
  isDateBookable,
  isValidDateStr,
  shiftDateStr,
} from './booking-window';

export type BookingWindowMode = 'weekly_friday_16' | 'rolling_days';

export interface SystemSettings {
  organizationName: string;
  enableMakeupBooking: boolean;
  enableDebugBooking: boolean;
  enableLiveWall: boolean;
  enableScoreReplacement: boolean;
  bookingWindowMode: BookingWindowMode;
  rollingWindowDays: number;
  replacementMaxDurationHours: number;
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  organizationName: 'MCN 预约工作台',
  enableMakeupBooking: true,
  enableDebugBooking: true,
  enableLiveWall: true,
  enableScoreReplacement: true,
  bookingWindowMode: 'weekly_friday_16',
  rollingWindowDays: 14,
  replacementMaxDurationHours: 6,
};

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** 合并并校验系统设置，确保任何缺失或越界字段回落到安全默认值 */
export function mergeSystemSettings(
  partial?: Partial<SystemSettings> | null,
): SystemSettings {
  if (!partial || typeof partial !== 'object') {
    return { ...DEFAULT_SYSTEM_SETTINGS };
  }

  const orgName =
    typeof partial.organizationName === 'string' && partial.organizationName.trim()
      ? partial.organizationName.trim().slice(0, 60)
      : DEFAULT_SYSTEM_SETTINGS.organizationName;

  const mode: BookingWindowMode =
    partial.bookingWindowMode === 'rolling_days' ||
    partial.bookingWindowMode === 'weekly_friday_16'
      ? partial.bookingWindowMode
      : DEFAULT_SYSTEM_SETTINGS.bookingWindowMode;

  return {
    organizationName: orgName,
    enableMakeupBooking:
      typeof partial.enableMakeupBooking === 'boolean'
        ? partial.enableMakeupBooking
        : DEFAULT_SYSTEM_SETTINGS.enableMakeupBooking,
    enableDebugBooking:
      typeof partial.enableDebugBooking === 'boolean'
        ? partial.enableDebugBooking
        : DEFAULT_SYSTEM_SETTINGS.enableDebugBooking,
    enableLiveWall:
      typeof partial.enableLiveWall === 'boolean'
        ? partial.enableLiveWall
        : DEFAULT_SYSTEM_SETTINGS.enableLiveWall,
    enableScoreReplacement:
      typeof partial.enableScoreReplacement === 'boolean'
        ? partial.enableScoreReplacement
        : DEFAULT_SYSTEM_SETTINGS.enableScoreReplacement,
    bookingWindowMode: mode,
    rollingWindowDays: clampInt(
      partial.rollingWindowDays,
      DEFAULT_SYSTEM_SETTINGS.rollingWindowDays,
      1,
      90,
    ),
    replacementMaxDurationHours: clampInt(
      partial.replacementMaxDurationHours,
      DEFAULT_SYSTEM_SETTINGS.replacementMaxDurationHours,
      1,
      24,
    ),
  };
}

/** 根据当前系统设置的预约窗口模式判断目标日期是否可预约 */
export function isDateBookableBySettings(
  dateStr: string,
  settings: SystemSettings,
  now = new Date(),
): boolean {
  if (!isValidDateStr(dateStr)) return false;

  if (settings.bookingWindowMode === 'rolling_days') {
    const today = getBeijingDateStr(now);
    const days = clampInt(settings.rollingWindowDays, 14, 1, 90);
    const maxDate = shiftDateStr(today, days - 1);
    return dateStr >= today && dateStr <= maxDate;
  }

  return isDateBookable(dateStr, now);
}
