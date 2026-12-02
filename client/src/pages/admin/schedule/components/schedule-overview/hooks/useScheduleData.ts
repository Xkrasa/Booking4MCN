import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import {
  adminScheduleKeys,
  roomMaintenanceKeys,
  useMaintenanceBlocks,
  useScheduleRooms,
  useWeeklySchedule,
} from '@/api/booking-queries';
import { dayScheduleKeys, useDaySchedule } from '@/api/admin-panel-queries';

export type ScheduleViewMode = 'board' | 'matrix' | 'cards';

/** 排班总览数据层：URL 参数、周/单日矩阵切换、排班/维保数据获取与刷新 */
export function useScheduleData() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const typeParam = searchParams.get('type');
  const weekParam = searchParams.get('week');
  const dateParam = searchParams.get('date');
  const roomParam = searchParams.get('room');
  const viewParam = searchParams.get('view');

  const type: 'streamer' | 'makeup' | 'debug' =
    typeParam === 'debug' ? 'debug' : typeParam === 'makeup' ? 'makeup' : 'streamer';
  const viewMode: ScheduleViewMode =
    viewParam === 'matrix' ? 'matrix' : viewParam === 'cards' ? 'cards' : 'board';
  const gridType: 'streamer' | 'makeup' = type === 'debug' ? 'streamer' : type;

  const matrixDate: string = useMemo(() => {
    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && dayjs(dateParam).isValid()) {
      return dateParam;
    }
    return dayjs().format('YYYY-MM-DD');
  }, [dateParam]);

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(roomParam);

  // URL 中 roomParam 变化时同步
  useEffect(() => {
    if (roomParam !== null) {
      setSelectedRoomId(roomParam);
    }
  }, [roomParam]);

  // 从 URL 的 week 参数直接派生 weekStart（解决周切换必须刷新页面的问题）
  const weekStart: Dayjs = useMemo(() => {
    if (weekParam && dayjs(weekParam).isValid()) {
      return dayjs(weekParam).startOf('day');
    }
    const now = dayjs();
    const day = now.day(); // 0 是周日, 1-6 是周一到周六
    const diffToMonday = day === 0 ? -6 : 1 - day;
    return now.add(diffToMonday, 'day').startOf('day');
  }, [weekParam]);

  const weekStartKey = useMemo(() => weekStart.format('YYYY-MM-DD'), [weekStart]);
  const debouncedWeekStartKey = useDebouncedValue(weekStartKey, 300);

  // 周一到周日（7 天）；useMemo 避免引用变化导致 effect 无限重跑
  const weekDays: Dayjs[] = useMemo(
    () => Array.from({ length: 7 }, (_, i) => weekStart.add(i, 'day')),
    [weekStart],
  );

  const debouncedWeekDateKeys = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i: number) =>
        dayjs(debouncedWeekStartKey).add(i, 'day').format('YYYY-MM-DD'),
      ),
    [debouncedWeekStartKey],
  );

  const isMatrixMode = viewMode === 'matrix' && type !== 'debug';
  const isWeeklyMode = viewMode !== 'matrix' && type !== 'debug';

  // 房间下拉走轻量端点：仅周看板/卡片模式需要选单房
  const roomsQuery = useScheduleRooms(gridType, isWeeklyMode);
  const rooms = roomsQuery.data?.rooms ?? null;

  // 房间集合首次落地时做一次回退（URL 房间无效 → 切到第一个可用房间）
  const roomFallbackApplied = useRef(false);
  useEffect(() => {
    if (!rooms) return;
    if (roomFallbackApplied.current) return;
    roomFallbackApplied.current = true;
    setSelectedRoomId((prev) => {
      if (prev && rooms.some((room) => room?.id === prev)) return prev;
      return rooms.length > 0 ? rooms[0].id : null;
    });
  }, [rooms]);

  const {
    dailySchedule,
    dailyStatusByDate,
    maintenanceByDate,
    maintenanceStatusByDate,
    degradedMetrics,
    degradedMaintenance: weeklyDegradedMaintenance,
    isLoading: weeklyLoading,
    error: weeklyError,
  } = useWeeklySchedule(
    debouncedWeekStartKey,
    debouncedWeekDateKeys,
    type,
    selectedRoomId,
    isWeeklyMode,
  );

  const dayScheduleQuery = useDaySchedule(matrixDate, gridType, isMatrixMode);
  const dayMaintenanceQuery = useMaintenanceBlocks(matrixDate, isMatrixMode);

  const loading = isMatrixMode
    ? dayScheduleQuery.isLoading
    : roomsQuery.isLoading || weeklyLoading;

  // 整面板错误只覆盖关键排班/房间拉取失败；单日维保失败作降级提示
  const hasError = isMatrixMode
    ? dayScheduleQuery.isError
    : roomsQuery.isError || Boolean(weeklyError);

  const degradedMaintenance = isMatrixMode
    ? dayMaintenanceQuery.isError
    : weeklyDegradedMaintenance;

  const refreshWeekly = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: adminScheduleKeys.weekly(debouncedWeekStartKey, type, selectedRoomId),
      }),
      queryClient.invalidateQueries({ queryKey: dayScheduleKeys.all }),
      queryClient.invalidateQueries({ queryKey: roomMaintenanceKeys.blocks(matrixDate) }),
    ]);
  }, [queryClient, debouncedWeekStartKey, type, selectedRoomId, matrixDate]);

  const { refetch: refetchRooms } = roomsQuery;
  const { refetch: refetchDaySchedule } = dayScheduleQuery;
  const { refetch: refetchDayMaintenance } = dayMaintenanceQuery;

  const retrySchedule = useCallback(() => {
    if (isMatrixMode) {
      void refetchDaySchedule();
      void refetchDayMaintenance();
      return;
    }
    void refetchRooms();
    void refreshWeekly();
  }, [isMatrixMode, refetchDaySchedule, refetchDayMaintenance, refetchRooms, refreshWeekly]);

  const updateSearchParams = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(updates)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // 切换资源域（直播 ↔ 妆造）时：允许新域再做一次房间回退，并清掉地址栏里的房间参数。
  // 旧域的房间 ID 在新域不存在，留着只会换来一张空网格。
  const previousTypeRef = useRef(type);
  useEffect(() => {
    if (previousTypeRef.current === type) return;
    previousTypeRef.current = type;
    roomFallbackApplied.current = false;
    updateSearchParams({ room: null });
  }, [type, updateSearchParams]);

  return {
    type,
    viewMode,
    matrixDate,
    selectedRoomId,
    setSelectedRoomId,
    weekStart,
    weekStartKey,
    weekDays,
    rooms,
    dailySchedule,
    dailyStatusByDate,
    maintenanceByDate,
    maintenanceStatusByDate,
    daySchedule: dayScheduleQuery.data,
    dayMaintenanceBlocks: dayMaintenanceQuery.data ?? [],
    degradedMetrics: isMatrixMode ? false : degradedMetrics,
    degradedMaintenance,
    loading,
    hasError,
    retrySchedule,
    refreshWeekly,
    updateSearchParams,
  };
}
