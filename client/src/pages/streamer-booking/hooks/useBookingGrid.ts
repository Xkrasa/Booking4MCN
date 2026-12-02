import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { logger } from '@/lib/logger';
import { getLiveBookings } from '@/api/live-booking';
import { getMaintenanceBlocks } from '@/api/room-maintenance';
import {
  findLiveMaintenance,
  mergeBookingHours,
  hasBookingConflict,
} from '@shared/booking-grid';
import { isBookingOccupyingHour } from '@shared/time-interval';
import { isLiveSlotStarted } from '@shared/live-booking';
import type { MaintenanceBlock } from '@shared/room-maintenance';
import type { BookingSlotItem } from '@shared/live-booking';

/** 与 `RoomSlotGrid` 的单元格状态一一对应（含"数据未知"） */
export type SlotCellState =
  | 'booked'
  | 'selected'
  | 'available'
  | 'closed'
  | 'maintenance'
  | 'unknown';

interface UseBookingGridParams {
  roomId: string;
  /** 当前预览日期（取已选日期中最后一个） */
  previewDate: Date | null;
  /**
   * 管理员补录（#管理员权限）：已开始的小时仍可选（后端对管理员豁免
   * 「时段已过」守卫）。普通运营保持与服务端同规则。
   */
  allowPastHours?: boolean;
}

/** 直播间时段网格：加载当日预约/维保/关闭时段，管理点选与冲突判定 */
export function useBookingGrid({
  roomId,
  previewDate,
  allowPastHours = false,
}: UseBookingGridParams) {
  const [bookings, setBookings] = useState<BookingSlotItem[]>([]);
  const [closedHours, setClosedHours] = useState<Set<number>>(new Set());
  const [maintenanceBlocks, setMaintenanceBlocks] = useState<MaintenanceBlock[]>([]);
  const [selectedHours, setSelectedHours] = useState<Set<number>>(new Set());
  const [gridLoading, setGridLoading] = useState(false);
  /**
   * 占用/维保数据的三态。`unknown` 表示"没拿到数据"，与"确认为空"必须区分：
   * 前者禁止点选与提交，否则用户会在一片"可约"的格子上点完、提交时才撞冲突。
   */
  const [gridStatus, setGridStatus] = useState<'idle' | 'loading' | 'ready' | 'unknown'>('idle');

  // 竞态守卫：快速切换预览日期/房间时仅保留最新一次请求的结果
  const fetchIdRef = useRef(0);

  const refreshGrid = useCallback(async () => {
    if (!roomId || !previewDate) {
      setBookings([]);
      setClosedHours(new Set());
      setMaintenanceBlocks([]);
      setGridStatus('idle');
      return;
    }
    const requestId = fetchIdRef.current + 1;
    fetchIdRef.current = requestId;
    setGridLoading(true);
    setGridStatus('loading');
    setSelectedHours(new Set());
    try {
      const dateStr = dayjs(previewDate).format('YYYY-MM-DD');
      const [res, maintenance] = await Promise.all([
        getLiveBookings(dateStr, roomId),
        getMaintenanceBlocks(dateStr),
      ]);
      if (fetchIdRef.current !== requestId) return;
      setBookings(res.items);
      // 当前房间当日生效中的维保块
      setMaintenanceBlocks(maintenance.items);
      // 当前房间当日关闭的小时集合（包含 closed 类型与维保时段）
      const closed = new Set<number>();
      for (const item of maintenance.items) {
        if (item.roomType !== 'live' || item.roomId !== roomId || item.maintenanceType !== 'closed') continue;
        const startH = Math.floor(item.startMinute / 60);
        const endH = Math.ceil(item.endMinute / 60);
        for (let h = startH; h < endH && h < 24; h++) closed.add(h);
      }
      setClosedHours(closed);
      setGridStatus('ready');
    } catch (err) {
      if (fetchIdRef.current !== requestId) return;
      // 失败时清空数据，避免渲染上一日期的 stale 占用状态误导冲突判断；
      // 同时把状态标成 unknown —— 清空后的"空"不等于"可约"。
      setBookings([]);
      setMaintenanceBlocks([]);
      setClosedHours(new Set());
      setGridStatus('unknown');
      logger.error('获取时段状态失败', err);
      toast.error('获取时段状态失败');
      return;
    } finally {
      if (fetchIdRef.current === requestId) {
        setGridLoading(false);
      }
    }
  }, [roomId, previewDate]);

  useEffect(() => {
    refreshGrid();
  }, [refreshGrid]);

  // 当前预览日期字符串（YYYY-MM-DD）：占用判定与创建侧守卫共用
  const previewDateStr = previewDate ? dayjs(previewDate).format('YYYY-MM-DD') : '';

  /**
   * 该小时格命中的预约：按「预约在该日期上的实际占用」判定（isBookingOccupyingHour
   * 支持前一日跨午夜延伸段）。修正旧实现的两个方向错位——把当日跨午夜预约的凌晨段
   * 错标到本日清晨、又看不到前一日跨午夜预约压在本日的清晨格子。
   */
  const bookingAt = (hour: number) =>
    bookings.find((b) =>
      isBookingOccupyingHour(b.bookingDate, b.startHour, b.endHour, previewDateStr, hour),
    );

  /** 该小时格命中的直播维保块 */
  const maintenanceAt = useCallback(
    (hour: number): MaintenanceBlock | undefined =>
      findLiveMaintenance(maintenanceBlocks, roomId, hour),
    [maintenanceBlocks, roomId],
  );

  /** 离散小时列表自动归并为连续时段区间 */
  const intervals = useMemo(() => mergeBookingHours(selectedHours), [selectedHours]);

  const totalSelectedHours = selectedHours.size;
  const hasConflict = hasBookingConflict(previewDateStr, intervals, bookings);

  /** 该小时已开始（含进行中）则不可选，与服务端创建守卫同规则（管理员补录豁免） */
  const isHourStarted = (hour: number) =>
    !allowPastHours && isLiveSlotStarted(previewDateStr, hour);

  // 已选小时随日期切换/时段开始变为不可选时自动剔除（与妆造侧自动清空同构）
  useEffect(() => {
    if (selectedHours.size === 0) return;
    const stale: number[] = [];
    for (const h of selectedHours) {
      if (isHourStarted(h)) stale.push(h);
    }
    if (stale.length === 0) return;
    setSelectedHours((prev) => {
      const next = new Set(prev);
      for (const h of stale) next.delete(h);
      return next;
    });
  }, [selectedHours, previewDateStr]);

  /** 单击切换点选各个独立时段 */
  const handleCellClick = (hour: number) => {
    if (gridStatus !== 'ready') return;
    if (closedHours.has(hour)) return;
    if (maintenanceAt(hour)) return;
    if (isHourStarted(hour)) return;
    setSelectedHours((prev) => {
      const next = new Set(prev);
      if (next.has(hour)) next.delete(hour);
      else next.add(hour);
      return next;
    });
  };

  /** 快捷预设时段 */
  const applyPresetHours = (preset: number[]) => {
    if (gridStatus !== 'ready') return;
    setSelectedHours((prev) => {
      const next = new Set(prev);
      for (const h of preset) {
        if (!closedHours.has(h) && !maintenanceAt(h) && !isHourStarted(h)) next.add(h);
      }
      return next;
    });
  };

  const clearSelectedHours = () => {
    setSelectedHours(new Set());
  };

  /** 拖选批量设置连续时段勾选态（保留高分置换已约格可选语义） */
  const setHoursSelection = useCallback(
    (hours: number[], selected: boolean) => {
      if (gridStatus !== 'ready') return;
      setSelectedHours((prev) => {
        const next = new Set(prev);
        for (const h of hours) {
          if (
            !Number.isInteger(h) ||
            h < 0 ||
            h >= 24 ||
            closedHours.has(h) ||
            Boolean(maintenanceAt(h)) ||
            (!allowPastHours && isLiveSlotStarted(previewDateStr, h))
          ) {
            continue;
          }
          if (selected) next.add(h);
          else next.delete(h);
        }
        return next;
      });
    },
    [gridStatus, closedHours, maintenanceAt, allowPastHours, previewDateStr],
  );

  /** 批量替换已选小时（如从全房日矩阵直约跳转预填），自动过滤不可约或已开始时段 */
  const replaceSelectedHours = useCallback(
    (hours: number[]) => {
      if (gridStatus !== 'ready') return;
      const next = new Set<number>();
      for (const h of hours) {
        if (
          Number.isInteger(h) &&
          h >= 0 &&
          h < 24 &&
          !closedHours.has(h) &&
          !maintenanceAt(h) &&
          (allowPastHours || !isLiveSlotStarted(previewDateStr, h))
        ) {
          next.add(h);
        }
      }
      setSelectedHours(next);
    },
    [gridStatus, closedHours, maintenanceAt, allowPastHours, previewDateStr],
  );

  const cellState = (hour: number): SlotCellState => {
    // 数据没拿到时，所有格子都是"未知"，绝不降级成可约
    if (gridStatus === 'unknown') return 'unknown';
    if (closedHours.has(hour)) return 'closed';
    if (maintenanceAt(hour)) return 'maintenance';
    if (isHourStarted(hour)) return 'closed';
    if (selectedHours.has(hour)) return 'selected';
    if (bookingAt(hour)) return 'booked';
    return 'available';
  };

  return {
    gridLoading,
    gridStatus,
    /** 失败后重试（与首次加载同一入口） */
    retryGrid: refreshGrid,
    selectedHours,
    maintenanceBlocks,
    intervals,
    totalSelectedHours,
    hasConflict,
    refreshGrid,
    bookingAt,
    maintenanceAt,
    handleCellClick,
    applyPresetHours,
    clearSelectedHours,
    setHoursSelection,
    replaceSelectedHours,
    cellState,
  };
}
