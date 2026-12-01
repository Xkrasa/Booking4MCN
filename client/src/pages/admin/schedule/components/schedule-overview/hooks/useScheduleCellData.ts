import { useCallback, useMemo } from 'react';
import type { Dayjs } from 'dayjs';
import type { ScheduleCell, ScheduleResponse } from '@shared/admin-schedule';
import { MAKEUP_SLOTS, MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';
import type { MaintenanceBlock } from '@shared/room-maintenance';
import type { ScheduleQueryState } from '@/api/booking-queries';

export interface UseScheduleCellDataParams {
  type: 'streamer' | 'makeup' | 'debug';
  gridType: 'streamer' | 'makeup';
  dailySchedule: Record<string, ScheduleResponse>;
  dailyStatusByDate: Record<string, ScheduleQueryState>;
  maintenanceByDate: Record<string, MaintenanceBlock[]>;
  maintenanceStatusByDate: Record<string, ScheduleQueryState>;
  selectedRoomId: string | null;
  weekDays: Dayjs[];
}

export function useScheduleCellData({
  type,
  gridType,
  dailySchedule,
  dailyStatusByDate,
  maintenanceByDate,
  maintenanceStatusByDate,
  selectedRoomId,
  weekDays,
}: UseScheduleCellDataParams) {
  // 兜底时间刻度标签，确保在网络延迟或首日无数据时日历结构依然完整。
  // 档位文案从共享常量派生，不在这里再抄一份——抄一份就会在改档位时漏掉。
  const fallbackLabels: string[] = useMemo(() => {
    if (type === 'makeup') {
      return MAKEUP_SLOTS.map((slot) => slot.name);
    }
    return Array.from({ length: 24 }, (_: unknown, i: number) => `${String(i).padStart(2, '0')}:00`);
  }, [type]);

  const timeSlotLabels: string[] = useMemo(() => {
    for (const d of weekDays) {
      const daySlots = dailySchedule[d.format('YYYY-MM-DD')]?.timeSlots;
      if (Array.isArray(daySlots) && daySlots.length > 0) {
        return daySlots.map((s: { label: string }) => s.label);
      }
    }
    return fallbackLabels;
  }, [weekDays, dailySchedule, fallbackLabels]);

  const getCell = useCallback(
    (date: Dayjs, label: string): ScheduleCell | undefined =>
      dailySchedule[date.format('YYYY-MM-DD')]?.timeSlots
        ?.find((s: { label?: string }) => s?.label === label)
        ?.bookings?.find((b: ScheduleCell | null | undefined) => b?.roomId === selectedRoomId),
    [dailySchedule, selectedRoomId],
  );

  /**
   * 该（日期 × 行）格子命中的维保块：
   * - 直播视图：行 = 小时，按 [h*60, (h+1)*60) 重叠判定；
   * - 妆造视图：行 = 档位（slotIdx+1），按档位分钟区间重叠判定。
   */
  const getMaintenanceForCell = useCallback(
    (date: Dayjs, slotIdx: number): MaintenanceBlock | undefined => {
      const blocks: MaintenanceBlock[] = maintenanceByDate[date.format('YYYY-MM-DD')] ?? [];
      if (!selectedRoomId) return undefined;
      const range =
        gridType === 'streamer'
          ? { start: slotIdx * 60, end: (slotIdx + 1) * 60 }
          : MAKEUP_SLOT_MINUTES[slotIdx + 1];
      if (!range) return undefined;

      if (gridType === 'streamer') {
        return blocks.find(
          (b: MaintenanceBlock) =>
            b.roomType === 'live' &&
            b.roomId === selectedRoomId &&
            b.startMinute < range.end &&
            b.endMinute > range.start,
        );
      }

      // 妆造视图：匹配化妆间维保 或 化妆师调休
      return blocks.find(
        (b: MaintenanceBlock) =>
          ((b.roomType === 'makeup' && b.roomId === selectedRoomId) || b.roomType === 'artist') &&
          b.startMinute < range.end &&
          b.endMinute > range.start,
      );
    },
    [maintenanceByDate, selectedRoomId, gridType],
  );

  const getDayStatus = useCallback(
    (date: Dayjs): ScheduleQueryState => {
      const dateKey = date.format('YYYY-MM-DD');
      const schedule = dailyStatusByDate[dateKey] ?? 'ready';
      const maintenance = maintenanceStatusByDate[dateKey] ?? 'ready';
      if (schedule === 'unknown' || maintenance === 'unknown') return 'unknown';
      if (schedule === 'loading' || maintenance === 'loading') return 'loading';
      return 'ready';
    },
    [dailyStatusByDate, maintenanceStatusByDate],
  );

  return { timeSlotLabels, getCell, getMaintenanceForCell, getDayStatus };
}
