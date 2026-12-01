import * as dayjsModule from 'dayjs';
import type { Dayjs } from 'dayjs';

const dayjsFn = ((dayjsModule as unknown as {
  default?: (value?: string | Date | Dayjs) => Dayjs;
}).default ?? dayjsModule) as unknown as (value?: string | Date | Dayjs) => Dayjs;

const toDay = (value?: string | Date | Dayjs) => dayjsFn(value);

import {
  resolveMakeupArtistSlotId,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import type { BookingSlotItem } from '@shared/live-booking';
import type { ScheduleCell, ScheduleResponse } from '@shared/admin-schedule';
import { SCHEDULE_WEEKDAYS } from '@shared/schedule-board';
import { getSurroundingDates } from '@shared/time-interval';

export interface BookingHourInterval {
  startHour: number;
  endHour: number;
}

export interface MobileScheduleItem {
  date: string;
  weekday: string;
  label: string;
  cell: ScheduleCell;
}

export interface MobileScheduleGroup {
  date: string;
  weekday: string;
  items: MobileScheduleItem[];
}

/** 将单房间周排班折叠为移动端可扫读的日期分组列表。 */
export function groupScheduleForMobile(
  weekDays: Array<string | Date | Dayjs>,
  dailySchedule: Record<string, ScheduleResponse>,
  roomId: string,
): MobileScheduleGroup[] {
  return weekDays.map((value) => {
    const date = toDay(value);
    const dateKey = date.format('YYYY-MM-DD');
    const weekdayIndex = (date.day() + 6) % 7;
    const timeSlots = dailySchedule[dateKey]?.timeSlots ?? [];
    const items = timeSlots.flatMap((slot) =>
      (slot.bookings ?? [])
        .filter((cell) => cell?.bookingId && cell.roomId === roomId)
        .map((cell) => ({
          date: dateKey,
          weekday: SCHEDULE_WEEKDAYS[weekdayIndex],
          label: slot.label,
          cell,
        })),
    );

    return {
      date: dateKey,
      weekday: SCHEDULE_WEEKDAYS[weekdayIndex],
      items,
    };
  });
}

/** 将离散小时集合归并为 [start, end) 连续区间。 */
export function mergeBookingHours(hours: Iterable<number>): BookingHourInterval[] {
  const sorted = Array.from(hours).sort((a, b) => a - b);
  const result: BookingHourInterval[] = [];

  for (const hour of sorted) {
    const last = result[result.length - 1];
    if (last && hour === last.endHour) {
      last.endHour = hour + 1;
      continue;
    }
    result.push({ startHour: hour, endHour: hour + 1 });
  }

  return result;
}

/**
 * 预约在目标日期上的占用区间；不压在目标日上时返回 null。
 * 跨午夜预约拆段后取落在本日的那一段：起始日占 [start, 24)，延伸段归次日网格。
 */
export function bookingIntervalOnDate(
  booking: Pick<BookingSlotItem, 'bookingDate' | 'startHour' | 'endHour'>,
  targetDate: string,
): BookingHourInterval | null {
  if (booking.bookingDate === targetDate) {
    const endHour = booking.endHour <= booking.startHour ? 24 : booking.endHour;
    return { startHour: booking.startHour, endHour };
  }
  const [prevDate] = getSurroundingDates(targetDate);
  if (booking.bookingDate === prevDate && booking.endHour <= booking.startHour) {
    return { startHour: 0, endHour: booking.endHour };
  }
  return null;
}

/**
 * 判断选中区间（目标日期当日，网格点选归并出的区间恒不跨午夜）是否与既有预约冲突。
 *
 * 占用按「预约在目标日期上的实际区段」判定：数据源含前一日的跨午夜预约，
 * 只有真正压在目标日上的区段才参与——当日跨午夜预约的凌晨段属于次日网格，
 * 前一日非跨午夜预约与本日选择无关。
 */
export function hasBookingConflict(
  targetDate: string,
  intervals: BookingHourInterval[],
  bookings: Pick<BookingSlotItem, 'bookingDate' | 'startHour' | 'endHour'>[],
): boolean {
  return intervals.some((interval) =>
    bookings.some((booking) => {
      const occ = bookingIntervalOnDate(booking, targetDate);
      return (
        occ !== null &&
        occ.startHour < interval.endHour &&
        interval.startHour < occ.endHour
      );
    }),
  );
}

export function findLiveMaintenance(
  blocks: MaintenanceBlock[],
  roomId: string,
  hour: number,
): MaintenanceBlock | undefined {
  return blocks.find(
    (block) =>
      block.roomType === 'live' &&
      block.roomId === roomId &&
      block.startMinute < (hour + 1) * 60 &&
      block.endMinute > hour * 60,
  );
}

export function findMakeupMaintenance(
  blocks: MaintenanceBlock[],
  roomId: string,
  startMinute: number,
  endMinute: number,
): MaintenanceBlock | undefined {
  return blocks.find(
    (block) =>
      block.roomType === 'makeup' &&
      block.roomId === roomId &&
      block.startMinute < endMinute &&
      block.endMinute > startMinute,
  );
}

export function isArtistLockedByMaintenance(
  blocks: MaintenanceBlock[],
  artistName: string,
  startMinute: number,
  endMinute: number,
): boolean {
  const targetId = resolveMakeupArtistSlotId(artistName);

  return blocks.some(
    (block) =>
      block.roomType === 'artist' &&
      block.roomId === targetId &&
      block.startMinute < endMinute &&
      block.endMinute > startMinute,
  );
}

/** 根据多个周起点与周几模板生成去重后的候选日期。 */
export function generateDatesFromTemplate(
  weekStarts: Array<string | Date | Dayjs>,
  weekdays: Iterable<number>,
  today = toDay(new Date()).startOf('day'),
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

    for (const weekStart of weekStarts.map((value) => toDay(value).startOf('day'))) {
    for (const weekday of weekdays) {
      const date = weekStart.add(weekday, 'day');
      if (date.isBefore(today)) continue;

      const key = date.format('YYYY-MM-DD');
      if (!seen.has(key)) {
        seen.add(key);
        result.push(key);
      }
    }
  }

  return result;
}
