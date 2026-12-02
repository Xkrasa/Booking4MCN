import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { AsyncPanelShell } from '@/components/states';
import { SegmentedControl } from '@/components/segmented-control';
import { MobileGroupList } from './components/MobileGroupList';
import { ScheduleBoard } from './components/ScheduleBoard';
import { ScheduleCards, type ScheduleCardItem } from './components/ScheduleCards';
import { DayRoomMatrix } from './components/DayRoomMatrix';
import { EditBookingDialog } from './components/EditBookingDialog';
import { CancelMakeupDialog } from './components/CancelMakeupDialog';
import { FeedbackDialog } from './components/FeedbackDialog';
import { ScheduleHeader } from './components/ScheduleHeader';
import { useScheduleData, type ScheduleViewMode } from './hooks/useScheduleData';
import { useFeedbackDialog } from './hooks/useFeedbackDialog';
import { useEditLiveBookingDialog } from './hooks/useEditLiveBookingDialog';
import { useScheduleDeleteDialogs } from './hooks/useScheduleDeleteDialogs';
import { useScheduleCellData } from './hooks/useScheduleCellData';
import DebugSlotBoard from '../debug/DebugSlotBoard';
import type { ScheduleCell, StreamerSearchItem } from '@shared/admin-schedule';
import {
  SCHEDULE_WEEKDAYS,
  formatScheduleHour,
} from '@shared/schedule-board';
import { toast } from 'sonner';
import { hasPermission, useMyRoles } from '@/hooks/use-user-profile';
import { useLiveRooms } from '@/api/booking-queries';
import { downloadCsv } from '@/lib/export-download';
import { Button } from '@/components/ui/button';

const ScheduleOverview: React.FC = () => {
  const navigate = useNavigate();
  const {
    type, viewMode, matrixDate, selectedRoomId, setSelectedRoomId, weekStart, weekStartKey, weekDays,
    rooms, dailySchedule, dailyStatusByDate, maintenanceByDate, maintenanceStatusByDate,
    daySchedule, dayMaintenanceBlocks,
    degradedMetrics, degradedMaintenance,
    loading, hasError, retrySchedule, refreshWeekly, updateSearchParams,
  } = useScheduleData();
  const { roles, permissions, isAuthorizing } = useMyRoles();
  const isAdmin: boolean = roles.includes('admin');
  // 调试视图对管理员与运营开放：运营只读查看占用，强制取消仍限管理员
  const canViewDebug: boolean = isAdmin || roles.includes('operator');
  // 妆造师（非管理员）：限制妆造图/上镜图等面板能力
  const isMakeupArtistUser: boolean = roles.includes('makeup_artist') && !roles.includes('admin');
  const canCreateLiveBooking =
    hasPermission(permissions, 'live_booking.create') || isAdmin;

  // 无调试视图权限时深链 ?type=debug 早返回不成立，主渲染路径按直播视图渲染；
  // 所有「视图相关」分支一律读 gridType，避免 'debug' 流入只认 streamer/makeup 的逻辑
  const gridType: 'streamer' | 'makeup' = type === 'debug' ? 'streamer' : type;

  // 仅全房日矩阵 + 直播域 + 持建单权限时拉取当前用户可约房间集合（守住 ADR-0023）
  const liveRoomsQuery = useLiveRooms(
    viewMode === 'matrix' && gridType === 'streamer' && canCreateLiveBooking,
  );
  const bookableRoomIds = useMemo(
    () => new Set((liveRoomsQuery.data ?? []).map((r) => r.id)),
    [liveRoomsQuery.data],
  );

  // 调试视图仅管理员与运营可见：其余角色经 URL 直达时回退到直播视图（type 置空）。
  // 必须等角色查询落定再判定，否则管理员深链会在角色加载中被抢跑重置
  useEffect(() => {
    if (type === 'debug' && !canViewDebug && !isAuthorizing) {
      updateSearchParams({ type: null });
    }
  }, [type, canViewDebug, isAuthorizing, updateSearchParams]);

  // 搜索定位：目标预约高亮约 2.2s 后清除，轮询等待房间切换后的网格重渲染再滚动
  const [highlightBookingId, setHighlightBookingId] = useState<string | null>(null);

  useEffect(() => {
    if (!highlightBookingId) return;
    let tries = 0;
    let fadeTimer: number | undefined;
    const pollTimer = window.setInterval(() => {
      tries += 1;
      const el = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-booking-id="${highlightBookingId}"]`),
      ).find((node) => node.getClientRects().length > 0);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.clearInterval(pollTimer);
        fadeTimer = window.setTimeout(() => setHighlightBookingId(null), 2200);
      } else if (tries >= 12) {
        window.clearInterval(pollTimer);
        setHighlightBookingId(null);
        toast.error('未找到目标预约卡片，请确认当前为网格视图后重试');
      }
    }, 250);
    return () => {
      window.clearInterval(pollTimer);
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
    };
  }, [highlightBookingId]);

  const handleLocateBooking = useCallback(
    (booking: StreamerSearchItem) => {
      if (booking.roomId !== selectedRoomId) {
        setSelectedRoomId(booking.roomId);
        updateSearchParams({ room: booking.roomId });
      }
      if (viewMode !== 'board') {
        toast.info('已切换到该直播间，滚动定位仅支持紧凑看板视图');
        setHighlightBookingId(null);
        return;
      }
      setHighlightBookingId(booking.bookingId);
    },
    [selectedRoomId, setSelectedRoomId, updateSearchParams, viewMode],
  );

  const feedbackDialog = useFeedbackDialog({
    refreshWeekly,
    type,
    isAdmin,
    isMakeupArtistUser,
  });
  const editDialog = useEditLiveBookingDialog({
    refreshWeekly,
    weekDays,
    dailySchedule,
    selectedRoomId,
    gridType,
  });
  const deleteDialogs = useScheduleDeleteDialogs({
    refreshWeekly,
    isAdmin,
  });

  const { timeSlotLabels, getCell, getMaintenanceForCell, getDayStatus } = useScheduleCellData({
    type,
    gridType,
    dailySchedule,
    dailyStatusByDate,
    maintenanceByDate,
    maintenanceStatusByDate,
    selectedRoomId,
    weekDays,
  });

  // 当前选中直播间名称
  const selectedRoomName = rooms?.find(
    (r) => r?.id === selectedRoomId,
  )?.name;

  // 主播维度聚合日程（单天内连续时段合并为完整区间，早晚两场分别连起）
  const streamerAgendas = useMemo<ScheduleCardItem[]>(() => {
    const streamerMap = new Map<
      string,
      {
        streamerNickname: string;
        operatorNames: Set<string>;
        groupLeaders: Set<string>;
        dayMap: Map<
          string,
          {
            date: string;
            weekday: string;
            sessions: ScheduleCardItem['days'][number]['sessions'];
          }
        >;
        countedDates: Set<string>;
        totalBookings: number;
        totalHours: number;
        totalRevenue: number;
        totalDuration: number;
      }
    >();

    for (const d of weekDays) {
      const dateKey = d.format('YYYY-MM-DD');
      const weekday = SCHEDULE_WEEKDAYS[d.day() === 0 ? 6 : d.day() - 1];
      const sched = dailySchedule[dateKey];
      if (!sched?.timeSlots?.length) continue;

      // 先按 roomId 收齐当日各槽位格，便于在单房单日内把连续小时合并成一段
      const slotsByRoom = new Map<string, Map<number, ScheduleCell>>();
      sched.timeSlots.forEach((slot, slotIdx) => {
        for (const cell of slot.bookings ?? []) {
          if (!cell?.bookingId || !cell.streamerNickname) continue;
          let roomSlots = slotsByRoom.get(cell.roomId);
          if (!roomSlots) {
            roomSlots = new Map<number, ScheduleCell>();
            slotsByRoom.set(cell.roomId, roomSlots);
          }
          roomSlots.set(slotIdx, cell);
        }
      });

      const slotCount = sched.timeSlots.length;
      for (const [roomId, roomSlots] of slotsByRoom.entries()) {
        const roomName =
          sched.rooms?.find((r) => r.id === roomId)?.name ?? (selectedRoomName || '直播间');

        let idx = 0;
        while (idx < slotCount) {
          const cell = roomSlots.get(idx);
          if (!cell?.bookingId || !cell.streamerNickname) {
            idx += 1;
            continue;
          }

          let endIdx = idx + 1;
          while (endIdx < slotCount) {
            const next = roomSlots.get(endIdx);
            const sameSession =
              next?.bookingId &&
              next.streamerNickname === cell.streamerNickname &&
              (next.bookingId === cell.bookingId ||
                (gridType === 'streamer' && next.status === cell.status));
            if (!sameSession) break;
            endIdx += 1;
          }

          const name = cell.streamerNickname;
          let agenda = streamerMap.get(name);
          if (!agenda) {
            agenda = {
              streamerNickname: name,
              operatorNames: new Set<string>(),
              groupLeaders: new Set<string>(),
              dayMap: new Map(),
              countedDates: new Set<string>(),
              totalBookings: 0,
              totalHours: 0,
              totalRevenue: 0,
              totalDuration: 0,
            };
            streamerMap.set(name, agenda);
          }

          if (cell.operatorName) agenda.operatorNames.add(cell.operatorName);
          if (cell.groupLeader) agenda.groupLeaders.add(cell.groupLeader);

          let dayGroup = agenda.dayMap.get(dateKey);
          if (!dayGroup) {
            dayGroup = { date: dateKey, weekday, sessions: [] };
            agenda.dayMap.set(dateKey, dayGroup);
          }

          const span = endIdx - idx;
          const timeLabel =
            gridType === 'streamer'
              ? `${formatScheduleHour(idx)}–${formatScheduleHour(endIdx)}`
              : (sched.timeSlots[idx]?.label ?? '');

          dayGroup.sessions.push({
            key: `${dateKey}-${roomId}-${cell.bookingId}-${idx}`,
            roomName,
            timeLabel,
            durationHours: span,
            status: cell.status,
          });
          agenda.totalBookings += 1;
          agenda.totalHours += span;

          if (!agenda.countedDates.has(dateKey)) {
            agenda.countedDates.add(dateKey);
            if (cell.actualRevenue) agenda.totalRevenue += Number(cell.actualRevenue);
            if (cell.actualDuration) agenda.totalDuration += Number(cell.actualDuration);
          }

          idx = endIdx;
        }
      }
    }

    return Array.from(streamerMap.values())
      .map((entry) => ({
        streamerNickname: entry.streamerNickname,
        operatorNames: Array.from(entry.operatorNames),
        groupLeaders: Array.from(entry.groupLeaders),
        totalBookings: entry.totalBookings,
        totalHours: entry.totalHours,
        totalDuration: entry.totalDuration,
        totalRevenue: entry.totalRevenue,
        days: Array.from(entry.dayMap.values()),
      }))
      .sort((a, b) => b.totalHours - a.totalHours || b.totalBookings - a.totalBookings);
  }, [weekDays, dailySchedule, selectedRoomName, gridType]);

  const setViewMode = (mode: ScheduleViewMode) => {
    updateSearchParams({ view: mode });
  };

  const setType = (nextType: 'streamer' | 'makeup' | 'debug') => {
    updateSearchParams({ type: nextType });
  };

  const prevWeek = () => {
    updateSearchParams({ week: weekStart.subtract(7, 'day').format('YYYY-MM-DD') });
  };

  const nextWeek = () => {
    updateSearchParams({ week: weekStart.add(7, 'day').format('YYYY-MM-DD') });
  };

  const goToCurrentWeek = () => {
    const now = dayjs();
    const weekday = now.day();
    const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
    updateSearchParams({
      week: now.add(diffToMonday, 'day').startOf('day').format('YYYY-MM-DD'),
      room: null,
    });
  };

  const prevMatrixDate = () => {
    updateSearchParams({
      date: dayjs(matrixDate).subtract(1, 'day').format('YYYY-MM-DD'),
    });
  };

  const nextMatrixDate = () => {
    updateSearchParams({
      date: dayjs(matrixDate).add(1, 'day').format('YYYY-MM-DD'),
    });
  };

  const goToTodayMatrixDate = () => {
    updateSearchParams({
      date: dayjs().format('YYYY-MM-DD'),
    });
  };

  const handleGoToBooking = useCallback(
    (selection: { roomId: string; date: string; start: number; end: number }) => {
      const qs = new URLSearchParams({
        roomId: selection.roomId,
        date: selection.date,
        start: String(selection.start),
        end: String(selection.end),
      });
      navigate(`/streamer-booking?${qs.toString()}`);
    },
    [navigate],
  );

  const handleExportCsv = useCallback(() => {
    if (viewMode === 'matrix') {
      const matrixRooms = daySchedule?.rooms ?? [];
      const roomNameById = new Map(matrixRooms.map((r) => [r.id, r.name]));
      const slots = daySchedule?.timeSlots ?? [];
      const rows: Array<Array<string | number>> = [];
      const seenBookingKeys = new Set<string>();
      slots.forEach((slot) => {
        for (const cell of slot.bookings ?? []) {
          if (!cell?.bookingId) continue;
          const dedupeKey = `${cell.roomId}:${cell.bookingId}`;
          if (gridType === 'streamer' && seenBookingKeys.has(dedupeKey)) continue;
          seenBookingKeys.add(dedupeKey);
          const slotLabel =
            gridType === 'streamer' && cell.startHour !== undefined && cell.endHour !== undefined
              ? `${formatScheduleHour(cell.startHour)}-${formatScheduleHour(cell.endHour)}`
              : slot.label;
          rows.push([
            matrixDate,
            roomNameById.get(cell.roomId) ?? cell.roomId,
            slotLabel,
            cell.status === 'pending_approval' ? '待审批' : '已确认',
            cell.streamerNickname ?? cell.associatedStreamer ?? '',
            cell.operatorName ?? '',
            cell.compositeScore ?? '',
          ]);
        }
      });
      if (rows.length === 0) {
        toast.info('当前视图暂无可导出的排班记录');
        return;
      }
      downloadCsv(
        `schedule-matrix-${gridType}-${matrixDate}.csv`,
        ['日期', '房间', '时段', '状态', '主播', '运营', '评分'],
        rows,
      );
      return;
    }

    const rows: Array<Array<string | number>> = [];
    for (const d of weekDays) {
      const dateKey = d.format('YYYY-MM-DD');
      const weekday = SCHEDULE_WEEKDAYS[d.day() === 0 ? 6 : d.day() - 1];
      const sched = dailySchedule[dateKey];
      if (!sched?.timeSlots?.length) continue;
      const roomNameById = new Map((sched.rooms ?? []).map((r) => [r.id, r.name]));
      const seen = new Set<string>();
      sched.timeSlots.forEach((slot) => {
        for (const cell of slot.bookings ?? []) {
          if (!cell?.bookingId || (selectedRoomId && cell.roomId !== selectedRoomId)) continue;
          const dedupeKey = `${cell.roomId}:${cell.bookingId}`;
          if (gridType === 'streamer' && seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          const slotLabel =
            gridType === 'streamer' && cell.startHour !== undefined && cell.endHour !== undefined
              ? `${formatScheduleHour(cell.startHour)}-${formatScheduleHour(cell.endHour)}`
              : slot.label;
          rows.push([
            dateKey,
            weekday,
            roomNameById.get(cell.roomId) ?? selectedRoomName ?? cell.roomId,
            slotLabel,
            cell.status === 'pending_approval' ? '待审批' : '已确认',
            cell.streamerNickname ?? cell.associatedStreamer ?? '',
            cell.operatorName ?? '',
            cell.compositeScore ?? '',
            cell.actualRevenue ?? '',
            cell.actualDuration ?? '',
          ]);
        }
      });
    }
    if (rows.length === 0) {
      toast.info('当前周暂无可导出的排班记录');
      return;
    }
    downloadCsv(
      `schedule-${gridType}-${weekStartKey}.csv`,
      ['日期', '星期', '房间', '时段', '状态', '主播', '运营', '评分', '实播流水', '实播时长'],
      rows,
    );
  }, [
    viewMode,
    daySchedule,
    gridType,
    matrixDate,
    weekDays,
    dailySchedule,
    selectedRoomId,
    selectedRoomName,
    weekStartKey,
  ]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const handleSelectRoom = (roomId: string) => {
    setSelectedRoomId(roomId);
    updateSearchParams({ room: roomId });
  };

  // 视图切换页签组：主视图与调试视图早返回分支共用同一份，保证两边都能切回
  const typeViewTabs = (
    <SegmentedControl<'streamer' | 'makeup' | 'debug'>
      ariaLabel="排班日历域切换"
      value={type}
      onChange={setType}
      options={
        canViewDebug
          ? [
              { value: 'streamer', label: '直播间' },
              { value: 'makeup', label: '妆造师' },
              { value: 'debug', label: '调试' },
            ]
          : [
              { value: 'streamer', label: '直播间' },
              { value: 'makeup', label: '妆造师' },
            ]
      }
    />
  );

  // 调试视图：canViewDebug 是硬渲染门，无权限角色深链 ?type=debug 首帧不得挂载档期板
  if (type === 'debug' && canViewDebug) {
    return (
      <Card className="rounded-lg border border-border bg-card shadow-xs">
        <CardHeader className="p-4 border-b border-border">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="text-sm font-bold tracking-tight text-foreground">
              调试档期（调试师 × 九档）
            </CardTitle>
            {typeViewTabs}
          </div>
        </CardHeader>
        <CardContent className="p-4">
          <DebugSlotBoard canForceCancel={isAdmin} />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="rounded-lg border border-border bg-card shadow-xs">
      <CardHeader className="p-4 border-b border-border space-y-0">
        <ScheduleHeader
          weekStart={weekStart}
          weekDays={weekDays}
          matrixDate={matrixDate}
          viewMode={viewMode}
          type={type}
          isAdmin={isAdmin}
          canViewDebug={canViewDebug}
          gridType={gridType}
          rooms={rooms ?? []}
          selectedRoomId={selectedRoomId}
          selectedRoomName={selectedRoomName}
          weekStartKey={weekStartKey}
          onSetViewMode={setViewMode}
          onSetType={setType}
          onPrevWeek={prevWeek}
          onNextWeek={nextWeek}
          onGoToCurrentWeek={goToCurrentWeek}
          onPrevMatrixDate={prevMatrixDate}
          onNextMatrixDate={nextMatrixDate}
          onGoToTodayMatrixDate={goToTodayMatrixDate}
          onSelectRoom={handleSelectRoom}
          onLocateBooking={handleLocateBooking}
          onExportCsv={handleExportCsv}
          onPrint={handlePrint}
        />
      </CardHeader>

      <CardContent className="p-0">
        <AsyncPanelShell
          isLoading={loading}
          isError={hasError}
          onRetry={retrySchedule}
          isEmpty={
            viewMode === 'matrix'
              ? (daySchedule?.rooms?.length ?? 0) === 0
              : viewMode !== 'cards' && timeSlotLabels.length === 0
          }
          loadingVariant="grid"
          loadingRows={6}
          loadingColumns={7}
          emptyClassName="h-64"
          emptyTitle={
            viewMode === 'matrix'
              ? (gridType === 'streamer' ? '暂无可用直播间排班数据' : '暂无可用化妆间排班数据')
              : selectedRoomId
                ? (gridType === 'streamer' ? '当前直播间暂无排班数据' : '当前化妆间暂无排班数据')
                : (gridType === 'streamer' ? '请选择直播间' : '请选择化妆间')
          }
        >
          {(degradedMetrics || degradedMaintenance) && (
            <div
              data-schedule-degraded-banner="true"
              className="flex items-center justify-between gap-3 border-b border-tone-attention-200/80 bg-tone-attention-50/85 px-4 py-2"
            >
              <span className="text-[13px] font-semibold text-tone-attention-800">
                {[
                  degradedMetrics ? '实播流水/时长指标暂不可用' : null,
                  degradedMaintenance ? '维保数据暂不可用' : null,
                ]
                  .filter(Boolean)
                  .join('；')}
                ，其余数据正常展示。
              </span>
              <Button variant="outline" size="sm" onClick={retrySchedule}>
                重试
              </Button>
            </div>
          )}
          {viewMode === 'matrix' ? (
            <DayRoomMatrix
              date={matrixDate}
              gridType={gridType}
              schedule={daySchedule}
              maintenanceBlocks={dayMaintenanceBlocks}
              isAdmin={isAdmin}
              canCreateLive={canCreateLiveBooking && gridType === 'streamer'}
              bookableRoomIds={bookableRoomIds}
              bookableRoomsLoading={liveRoomsQuery.isLoading}
              onOpenEdit={editDialog.open}
              onOpenFeedback={feedbackDialog.open}
              onGoToBooking={handleGoToBooking}
            />
          ) : viewMode === 'cards' ? (
            <div className="p-4">
              <ScheduleCards agendas={streamerAgendas} type={gridType} />
            </div>
          ) : (
            <>
              <MobileGroupList
                weekDays={weekDays}
                timeSlotLabels={timeSlotLabels}
                type={gridType}
                highlightBookingId={highlightBookingId}
                getCell={getCell}
                getMaintenanceForCell={getMaintenanceForCell}
                onOpenFeedback={feedbackDialog.open}
                onOpenEdit={editDialog.open}
                onOpenDelete={(cell) => deleteDialogs.setDeleteTarget(cell)}
                onCancelMakeup={deleteDialogs.openCancelMakeup}
                isAdmin={isAdmin}
                getDayStatus={getDayStatus}
                onRetryDay={retrySchedule}
              />
              <ScheduleBoard
                weekDays={weekDays}
                timeSlotLabels={timeSlotLabels}
                type={gridType}
                isAdmin={isAdmin}
                highlightBookingId={highlightBookingId}
                getCell={getCell}
                getMaintenanceForCell={getMaintenanceForCell}
                getDayStatus={getDayStatus}
                onRetryDay={retrySchedule}
                onOpenFeedback={feedbackDialog.open}
                onOpenEdit={editDialog.open}
                onRequestDelete={deleteDialogs.setDeleteTarget}
                onRequestCancelMakeup={deleteDialogs.openCancelMakeup}
              />
            </>
          )}
        </AsyncPanelShell>
      </CardContent>

      <FeedbackDialog
        feedbackTarget={feedbackDialog.target}
        feedbackSaving={feedbackDialog.saving}
        isAdmin={isAdmin}
        isMakeupArtistUser={isMakeupArtistUser}
        makeupImageUpload={feedbackDialog.makeupImageUpload}
        onscreenImageUpload={feedbackDialog.onscreenImageUpload}
        onSetFeedbackTarget={feedbackDialog.setTarget}
        onClose={feedbackDialog.close}
        onSave={feedbackDialog.save}
      />

      {/* 考勤调整区只对直播域可提交（editDialog.save 内的 gridType 门）；妆造域的原因入口在
          「妆造考勤」面板 —— 这里对 undefined 不渲染，避免妆造卡片出现填了不生效的输入框 */}
      <EditBookingDialog
        editTarget={editDialog.target}
        editDate={editDialog.date}
        editStart={editDialog.start}
        editEnd={editDialog.end}
        editNickname={editDialog.nickname}
        editStatus={editDialog.status}
        editAttendanceStatus={editDialog.attendanceStatus}
        editAttendanceReason={editDialog.attendanceReason}
        editCancelReason={editDialog.cancelReason}
        editSaving={editDialog.saving}
        onEditDateChange={editDialog.setDate}
        onEditStartChange={editDialog.setStart}
        onEditEndChange={editDialog.setEnd}
        onEditNicknameChange={editDialog.setNickname}
        onEditStatusChange={editDialog.setStatus}
        onEditAttendanceStatusChange={
          gridType === 'streamer' ? editDialog.setAttendanceStatus : undefined
        }
        onEditAttendanceReasonChange={
          gridType === 'streamer' ? editDialog.setAttendanceReason : undefined
        }
        onEditCancelReasonChange={editDialog.setCancelReason}
        onClose={editDialog.close}
        onSave={editDialog.save}
        deleteTarget={deleteDialogs.deleteTarget}
        deleting={deleteDialogs.deleting}
        onDeleteTargetChange={deleteDialogs.setDeleteTarget}
        onDelete={deleteDialogs.handleDelete}
      />
      <CancelMakeupDialog
        cancelMakeupTarget={deleteDialogs.cancelMakeupTarget}
        cancelMakeupReason={deleteDialogs.cancelMakeupReason}
        cancelingMakeup={deleteDialogs.cancelingMakeup}
        onReasonChange={deleteDialogs.setCancelMakeupReason}
        onClose={deleteDialogs.closeCancelMakeup}
        onCancel={deleteDialogs.handleCancelMakeup}
      />
    </Card>
  );
};

export default ScheduleOverview;
