import { BadRequestException } from '@nestjs/common';
import { isDateBookable, isValidDateStr } from '@shared/booking-window';
import { isDateBookableBySettings, type SystemSettings } from '@shared/system-settings';
import { isLiveSlotStarted } from '@shared/live-booking';
import { durationHours } from '@shared/time-interval';

export interface LiveSlotValidationInput {
  bookingDate: string;
  startHour: number;
  endHour: number;
}

export interface LiveSlotBookableOptions {
  /** 是否检查预约开放窗口与「开始小时已过」（管理员路径传 false） */
  requireWindowAndNotStarted?: boolean;
  /** 是否一并拒绝 startHour === endHour（默认 true；若调用方需延后到封禁/运营校验之后再检，可传 false） */
  checkNotEqual?: boolean;
  /** 最大单次连续时长上限（小时）；联动预约传 6 */
  maxDurationHours?: number;
  /** 超过 maxDurationHours 时的错误提示 */
  maxDurationMessage?: string;
  /** 普通创建路径的预约窗口设置；管理员路径不启用窗口检查。 */
  settings?: SystemSettings;
}

/** 校验直播起止小时为合法整点：startHour ∈ [0, 23]，endHour ∈ [0, 24]（24 表示当天 24:00） */
export function assertValidLiveHourRange(startHour: number, endHour: number): void {
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    startHour > 23 ||
    endHour < 0 ||
    endHour > 24
  ) {
    throw new BadRequestException(
      '起止小时必须为 0-24 的整数（endHour 24 表示当天 24 点）',
    );
  }
}

/** 校验预约日期为合法 YYYY-MM-DD 日历日期 */
export function assertValidLiveDate(bookingDate: string): void {
  if (!isValidDateStr(bookingDate)) {
    throw new BadRequestException(
      '预约日期格式无效（应为合法的 YYYY-MM-DD 日历日期）',
    );
  }
}

/**
 * 校验起止小时不相等（防止跨午夜归一将 start===end 误放大为 24h）并返回连续时长（小时）。
 * 可选校验最大时长上限。
 */
export function assertLiveHoursNotEqual(
  startHour: number,
  endHour: number,
  opts?: { maxDurationHours?: number; maxDurationMessage?: string },
): number {
  if (startHour === endHour) {
    throw new BadRequestException('起止小时不能相同，预约时段至少 1 小时');
  }
  const duration = durationHours(startHour, endHour);
  if (opts?.maxDurationHours !== undefined && duration > opts.maxDurationHours) {
    throw new BadRequestException(
      opts.maxDurationMessage ??
        `预约时长不能超过 ${opts.maxDurationHours} 小时`,
    );
  }
  return duration;
}

/**
 * 直播时段综合校验（纯函数，供用户创建 / 联动创建 / 管理员强创与改时段共用）。
 * 返回本次时段时长（小时）；当 `checkNotEqual === false` 时返回 `durationHours(startHour, endHour)`。
 */
export function assertLiveSlotBookable(
  input: LiveSlotValidationInput,
  opts: LiveSlotBookableOptions = {},
): number {
  assertValidLiveHourRange(input.startHour, input.endHour);
  assertValidLiveDate(input.bookingDate);

  if (opts.requireWindowAndNotStarted) {
    if (!(opts.settings ? isDateBookableBySettings(input.bookingDate, opts.settings) : isDateBookable(input.bookingDate))) {
      throw new BadRequestException('该日期不在可预约范围内');
    }
    if (isLiveSlotStarted(input.bookingDate, input.startHour)) {
      throw new BadRequestException(`时段 ${input.startHour}:00 已过，不可预约`);
    }
  }

  if (opts.checkNotEqual !== false) {
    return assertLiveHoursNotEqual(input.startHour, input.endHour, {
      maxDurationHours: opts.maxDurationHours,
      maxDurationMessage: opts.maxDurationMessage,
    });
  }
  return durationHours(input.startHour, input.endHour);
}
