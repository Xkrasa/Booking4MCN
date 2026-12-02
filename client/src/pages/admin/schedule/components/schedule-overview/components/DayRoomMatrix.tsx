import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Lock, Wrench, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FieldChip } from '@/components/business-ui/field-chip';
import { cn } from '@/lib/utils';
import type { ScheduleCell, ScheduleResponse, ScheduleRoomItem } from '@shared/admin-schedule';
import { getBeijingDateStr } from '@shared/booking-window';
import { isLiveSlotStarted } from '@shared/live-booking';
import { MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';
import type { MaintenanceBlock } from '@shared/room-maintenance';
import {
  ATTENDANCE_STATUS_TONES,
  describeMaintenanceBlock,
  describeStreamerAttendance,
  formatScheduleHour,
} from '@shared/schedule-board';

export interface MatrixBookingSelection {
  roomId: string;
  roomName: string;
  startHour: number;
  endHour: number;
}

interface DayRoomMatrixProps {
  date: string;
  gridType: 'streamer' | 'makeup';
  schedule: ScheduleResponse | undefined;
  maintenanceBlocks: MaintenanceBlock[];
  isAdmin: boolean;
  canCreateLive: boolean;
  bookableRoomIds: Set<string>;
  bookableRoomsLoading: boolean;
  onOpenEdit: (cell: ScheduleCell, fallbackDate?: string) => void;
  onOpenFeedback: (cell: ScheduleCell) => void;
  onGoToBooking: (selection: {
    roomId: string;
    date: string;
    start: number;
    end: number;
  }) => void;
}

type SlotSegment =
  | {
      kind: 'booking';
      colStart: number;
      colSpan: number;
      cell: ScheduleCell;
    }
  | {
      kind: 'maintenance';
      colStart: number;
      colSpan: 1;
      maintenance: MaintenanceBlock;
    }
  | {
      kind: 'closed';
      colStart: number;
      colSpan: 1;
    }
  | {
      kind: 'past';
      colStart: number;
      colSpan: 1;
    }
  | {
      kind: 'forbidden';
      colStart: number;
      colSpan: 1;
    }
  | {
      kind: 'available';
      colStart: number;
      colSpan: 1;
    };

function getBeijingCurrentHour(): number {
  return (new Date().getUTCHours() + 8) % 24;
}

function findCellMaintenance(
  blocks: MaintenanceBlock[],
  roomId: string,
  colIdx: number,
  gridType: 'streamer' | 'makeup',
): MaintenanceBlock | undefined {
  const range =
    gridType === 'streamer'
      ? { start: colIdx * 60, end: (colIdx + 1) * 60 }
      : MAKEUP_SLOT_MINUTES[colIdx + 1];
  if (!range) return undefined;
  if (gridType === 'streamer') {
    return blocks.find(
      (b) =>
        b.roomType === 'live' &&
        b.roomId === roomId &&
        b.startMinute < range.end &&
        b.endMinute > range.start,
    );
  }
  return blocks.find(
    (b) =>
      ((b.roomType === 'makeup' && b.roomId === roomId) || b.roomType === 'artist') &&
      b.startMinute < range.end &&
      b.endMinute > range.start,
  );
}

interface MatrixRoomRowProps {
  room: ScheduleRoomItem;
  gridType: 'streamer' | 'makeup';
  date: string;
  slotCount: number;
  cellsByCol: Array<ScheduleCell | undefined>;
  maintenanceBlocks: MaintenanceBlock[];
  isAdmin: boolean;
  canCreateLive: boolean;
  roomBookable: boolean;
  bookableRoomsLoading: boolean;
  selectedRangeForRoom: { minCol: number; maxCol: number } | null;
  onCellPointerDown: (roomId: string, roomName: string, colIdx: number) => void;
  onCellPointerEnter: (roomId: string, colIdx: number) => void;
  onOpenEdit: (cell: ScheduleCell, fallbackDate?: string) => void;
  onOpenFeedback: (cell: ScheduleCell) => void;
}

const MatrixRoomRow = memo(function MatrixRoomRow({
  room,
  gridType,
  date,
  slotCount,
  cellsByCol,
  maintenanceBlocks,
  isAdmin,
  canCreateLive,
  roomBookable,
  bookableRoomsLoading,
  selectedRangeForRoom,
  onCellPointerDown,
  onCellPointerEnter,
  onOpenEdit,
  onOpenFeedback,
}: MatrixRoomRowProps) {
  const segments = useMemo<SlotSegment[]>(() => {
    const out: SlotSegment[] = [];
    let colIdx = 0;
    while (colIdx < slotCount) {
      const cell = cellsByCol[colIdx];
      if (cell?.bookingId) {
        let nextIdx = colIdx + 1;
        if (gridType === 'streamer') {
          while (nextIdx < slotCount && cellsByCol[nextIdx]?.bookingId === cell.bookingId) {
            nextIdx += 1;
          }
        }
        out.push({
          kind: 'booking',
          colStart: colIdx,
          colSpan: nextIdx - colIdx,
          cell,
        });
        colIdx = nextIdx;
        continue;
      }

      const maintenance = findCellMaintenance(maintenanceBlocks, room.id, colIdx, gridType);
      if (maintenance) {
        if (maintenance.maintenanceType === 'closed') {
          out.push({ kind: 'closed', colStart: colIdx, colSpan: 1 });
        } else {
          out.push({ kind: 'maintenance', colStart: colIdx, colSpan: 1, maintenance });
        }
        colIdx += 1;
        continue;
      }

      if (cell?.closed) {
        out.push({ kind: 'closed', colStart: colIdx, colSpan: 1 });
        colIdx += 1;
        continue;
      }

      if (room.active === false) {
        out.push({ kind: 'past', colStart: colIdx, colSpan: 1 });
        colIdx += 1;
        continue;
      }

      if (gridType === 'streamer' && canCreateLive) {
        if (!bookableRoomsLoading && !roomBookable) {
          out.push({ kind: 'forbidden', colStart: colIdx, colSpan: 1 });
          colIdx += 1;
          continue;
        }
        if (!isAdmin && isLiveSlotStarted(date, colIdx)) {
          out.push({ kind: 'past', colStart: colIdx, colSpan: 1 });
          colIdx += 1;
          continue;
        }
        out.push({ kind: 'available', colStart: colIdx, colSpan: 1 });
      } else {
        out.push({ kind: 'past', colStart: colIdx, colSpan: 1 });
      }
      colIdx += 1;
    }
    return out;
  }, [
    slotCount,
    cellsByCol,
    gridType,
    maintenanceBlocks,
    room.id,
    room.active,
    canCreateLive,
    bookableRoomsLoading,
    roomBookable,
    isAdmin,
    date,
  ]);

  const tags = room.tags ?? [];

  return (
    <tr className="border-b border-border/70 last:border-b-0">
      <th
        scope="row"
        className="sticky left-0 z-10 w-36 min-w-36 border-r border-border bg-card px-3 py-2 text-left text-xs font-semibold text-foreground align-middle"
      >
        <div className="flex items-center gap-1 min-w-0">
          <span className="truncate" title={room.name}>
            {room.name}
          </span>
          {room.active === false && (
            <FieldChip family="neutral" className="py-0 text-xs">
              已停用
            </FieldChip>
          )}
        </div>
        {tags.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {tags.slice(0, 2).map((tag) => (
              <FieldChip key={tag} family="neutral" className="max-w-20 truncate py-0 text-xs">
                {tag}
              </FieldChip>
            ))}
            {tags.length > 2 && (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                +{tags.length - 2}
              </span>
            )}
          </div>
        )}
        {room.active !== false && canCreateLive && !bookableRoomsLoading && !roomBookable && (
          <div className="text-xs font-normal text-muted-foreground">无预约权限</div>
        )}
      </th>

      {segments.map((seg) => {
        if (seg.kind === 'booking') {
          const { cell, colStart, colSpan } = seg;
          const isPending = cell.status === 'pending_approval';
          const attendance = describeStreamerAttendance(cell);
          const timeText =
            gridType === 'streamer'
              ? `${formatScheduleHour(colStart)}–${formatScheduleHour(colStart + colSpan)}`
              : '';
          const tooltipParts = [
            cell.streamerNickname || '已预约',
            timeText,
            cell.operatorName ? `运营：${cell.operatorName}` : '',
            cell.compositeScore !== null && cell.compositeScore !== undefined
              ? `评分：${cell.compositeScore}`
              : '',
            isPending ? '待审批' : '已确认',
          ].filter(Boolean);

          const clickable = gridType === 'makeup' || isAdmin;

          return (
            <td
              key={`${room.id}-b-${colStart}`}
              colSpan={colSpan}
              className="border-r border-border/60 p-1 align-middle"
            >
              <button
                type="button"
                data-booking-id={cell.bookingId ?? undefined}
                disabled={!clickable}
                title={tooltipParts.join(' · ')}
                onClick={() => {
                  if (gridType === 'makeup') {
                    onOpenFeedback(cell);
                  } else if (isAdmin) {
                    onOpenEdit(cell, date);
                  }
                }}
                className={cn(
                  'w-full rounded px-2 py-1.5 text-left text-xs transition-colors',
                  isPending
                    ? 'bg-tone-attention-50/80 border border-tone-attention-200 text-tone-attention-950'
                    : 'bg-tone-confirmed-50/75 border border-tone-confirmed-200 text-tone-confirmed-950',
                  clickable ? 'cursor-pointer hover:brightness-95' : 'cursor-default',
                )}
              >
                <div className="flex items-center gap-1 min-w-0">
                  {attendance && gridType === 'streamer' && (
                    <span
                      className={cn(
                        'size-2 rounded-full shrink-0',
                        ATTENDANCE_STATUS_TONES[attendance.status].dotClass,
                      )}
                    />
                  )}
                  <span className="truncate font-semibold leading-tight">
                    {cell.streamerNickname || cell.associatedStreamer || '已预约'}
                  </span>
                  {isPending && (
                    <span className="shrink-0 rounded border border-tone-attention-200 bg-tone-attention-100/90 px-1 py-px text-xs font-semibold text-tone-attention-800">
                      待审
                    </span>
                  )}
                </div>
                {colSpan >= 2 && timeText && (
                  <div className="mt-0.5 truncate text-xs font-normal text-muted-foreground tabular-nums">
                    {timeText}
                    {cell.operatorName ? ` · ${cell.operatorName}` : ''}
                  </div>
                )}
              </button>
            </td>
          );
        }

        if (seg.kind === 'maintenance') {
          const desc = describeMaintenanceBlock(seg.maintenance);
          return (
            <td
              key={`${room.id}-m-${seg.colStart}`}
              title={desc.tooltip}
              className="maintenance-stripes h-12 border-r border-border/60 px-1 text-center align-middle text-xs text-muted-foreground"
            >
              <span className="inline-flex items-center justify-center">
                {desc.isLeave ? <Lock className="size-3.5" /> : <Wrench className="size-3.5" />}
              </span>
            </td>
          );
        }

        if (seg.kind === 'closed') {
          return (
            <td
              key={`${room.id}-c-${seg.colStart}`}
              title="时段已关闭"
              className="slot-closed-stripes h-12 border-r border-border/60 text-center align-middle"
            />
          );
        }

        if (seg.kind === 'forbidden') {
          return (
            <td
              key={`${room.id}-f-${seg.colStart}`}
              title="无该房预约权限"
              aria-disabled="true"
              data-matrix-forbidden="true"
              className="h-12 border-r border-border/60 bg-muted/40 text-center align-middle cursor-not-allowed"
            />
          );
        }

        if (seg.kind === 'past') {
          return (
            <td
              key={`${room.id}-p-${seg.colStart}`}
              title={room.active === false ? '该房间已停用，仅保留历史排班' : undefined}
              data-matrix-disabled={room.active === false ? 'true' : undefined}
              className="h-12 border-r border-border/60 bg-muted/20 align-middle"
            />
          );
        }

        const isSelected =
          selectedRangeForRoom !== null &&
          seg.colStart >= selectedRangeForRoom.minCol &&
          seg.colStart <= selectedRangeForRoom.maxCol;

        return (
          <td
            key={`${room.id}-a-${seg.colStart}`}
            data-matrix-room-id={room.id}
            data-matrix-col={seg.colStart}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              onCellPointerDown(room.id, room.name, seg.colStart);
            }}
            onPointerEnter={() => onCellPointerEnter(room.id, seg.colStart)}
            title={`${room.name} ${formatScheduleHour(seg.colStart)}–${formatScheduleHour(seg.colStart + 1)} 空闲（点击或横向拖选预约）`}
            className={cn(
              'h-12 border-r border-border/60 align-middle select-none transition-colors cursor-crosshair',
              isSelected
                ? 'bg-primary/15 ring-1 ring-inset ring-primary/60'
                : 'bg-card hover:bg-muted/45',
            )}
          />
        );
      })}
    </tr>
  );
});

/**
 * 全房间 × 24h 单日矩阵：
 * - 回答“今天/某天哪间房哪段空着”，连续多小时预约合并跨列；
 * - 直播域持建单权限时支持横向拖选空白格点击直约，按 ADR-0023 禁止对无权房间发起直约。
 */
export const DayRoomMatrix: React.FC<DayRoomMatrixProps> = ({
  date,
  gridType,
  schedule,
  maintenanceBlocks,
  isAdmin,
  canCreateLive,
  bookableRoomIds,
  bookableRoomsLoading,
  onOpenEdit,
  onOpenFeedback,
  onGoToBooking,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rooms = schedule?.rooms ?? [];
  const timeSlots = schedule?.timeSlots ?? [];
  const slotCount = timeSlots.length;
  const todayStr = getBeijingDateStr();
  const currentHour = date === todayStr && gridType === 'streamer' ? getBeijingCurrentHour() : -1;

  // 索引房间 × 列，O(rooms * slots) 一次性建索引
  const roomCellsMap = useMemo(() => {
    const map = new Map<string, Array<ScheduleCell | undefined>>();
    for (const room of rooms) {
      map.set(room.id, new Array<ScheduleCell | undefined>(slotCount));
    }
    timeSlots.forEach((slot, colIdx) => {
      for (const cell of slot.bookings ?? []) {
        if (!cell?.roomId) continue;
        const arr = map.get(cell.roomId);
        if (arr) arr[colIdx] = cell;
      }
    });
    return map;
  }, [rooms, timeSlots, slotCount]);

  // 计算每间房每列是否可交互（用于拖选跨越非空闲格时自动截断到连续空闲段）
  const availableColSets = useMemo(() => {
    const map = new Map<string, Set<number>>();
    if (gridType !== 'streamer' || !canCreateLive) return map;
    for (const room of rooms) {
      const set = new Set<number>();
      if (room.active !== false && (bookableRoomsLoading || bookableRoomIds.has(room.id))) {
        const arr = roomCellsMap.get(room.id) ?? [];
        for (let colIdx = 0; colIdx < slotCount; colIdx += 1) {
          const cell = arr[colIdx];
          if (cell?.bookingId || cell?.closed) continue;
          if (findCellMaintenance(maintenanceBlocks, room.id, colIdx, 'streamer')) continue;
          if (!isAdmin && isLiveSlotStarted(date, colIdx)) continue;
          set.add(colIdx);
        }
      }
      map.set(room.id, set);
    }
    return map;
  }, [
    gridType,
    canCreateLive,
    rooms,
    bookableRoomsLoading,
    bookableRoomIds,
    roomCellsMap,
    slotCount,
    maintenanceBlocks,
    isAdmin,
    date,
  ]);

  const [drag, setDrag] = useState<{
    roomId: string;
    roomName: string;
    anchorCol: number;
    currentCol: number;
  } | null>(null);
  const [selection, setSelection] = useState<MatrixBookingSelection | null>(null);

  // 切换日期或资源域时清除已有拖选
  useEffect(() => {
    setDrag(null);
    setSelection(null);
  }, [date, gridType]);

  // 直播域自动滚动到 08:00 附近，避开凌晨空白区
  useEffect(() => {
    if (gridType !== 'streamer' || !scrollRef.current || slotCount < 10) return;
    const col8Header = scrollRef.current.querySelector<HTMLElement>('[data-matrix-header-col="8"]');
    if (col8Header) {
      const targetLeft = Math.max(0, col8Header.offsetLeft - 144);
      scrollRef.current.scrollLeft = targetLeft;
    }
  }, [date, gridType, slotCount]);

  const dragRef = useRef(drag);
  dragRef.current = drag;

  useEffect(() => {
    if (!drag) return;
    const handlePointerUp = () => {
      const cur = dragRef.current;
      setDrag(null);
      if (!cur) return;
      const startHour = Math.min(cur.anchorCol, cur.currentCol);
      const endHour = Math.max(cur.anchorCol, cur.currentCol) + 1;
      setSelection({
        roomId: cur.roomId,
        roomName: cur.roomName,
        startHour,
        endHour,
      });
    };
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [Boolean(drag)]);

  const handleCellPointerDown = useCallback(
    (roomId: string, roomName: string, colIdx: number) => {
      const avail = availableColSets.get(roomId);
      if (!avail?.has(colIdx)) return;
      setSelection(null);
      setDrag({ roomId, roomName, anchorCol: colIdx, currentCol: colIdx });
    },
    [availableColSets],
  );

  const handleCellPointerEnter = useCallback(
    (roomId: string, colIdx: number) => {
      setDrag((prev) => {
        if (!prev || prev.roomId !== roomId) return prev;
        const avail = availableColSets.get(roomId);
        if (!avail) return prev;
        const step = colIdx >= prev.anchorCol ? 1 : -1;
        let furthest = prev.anchorCol;
        for (let c = prev.anchorCol; step > 0 ? c <= colIdx : c >= colIdx; c += step) {
          if (!avail.has(c)) break;
          furthest = c;
        }
        return prev.currentCol === furthest ? prev : { ...prev, currentCol: furthest };
      });
    },
    [availableColSets],
  );

  const activeHighlight = useMemo(() => {
    if (drag) {
      return {
        roomId: drag.roomId,
        minCol: Math.min(drag.anchorCol, drag.currentCol),
        maxCol: Math.max(drag.anchorCol, drag.currentCol),
      };
    }
    if (selection) {
      return {
        roomId: selection.roomId,
        minCol: selection.startHour,
        maxCol: selection.endHour - 1,
      };
    }
    return null;
  }, [drag, selection]);

  if (rooms.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-muted-foreground">
        当日暂无可展示的排班房间
      </div>
    );
  }

  return (
    <div className="space-y-3 p-4">
      {selection && (
        <div
          role="region"
          aria-label="矩阵快捷预约"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-tone-confirmed-200 bg-tone-confirmed-50/75 px-3 py-2 text-xs text-tone-confirmed-950"
        >
          <span className="font-semibold tabular-nums">
            已选：{selection.roomName} · {formatScheduleHour(selection.startHour)}–
            {formatScheduleHour(selection.endHour)}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() =>
                onGoToBooking({
                  roomId: selection.roomId,
                  date,
                  start: selection.startHour,
                  end: selection.endHour,
                })
              }
            >
              去预约 {selection.roomName} · {formatScheduleHour(selection.startHour)}–
              {formatScheduleHour(selection.endHour)}
              <ArrowRight className="size-3.5 ml-1" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setSelection(null)}
            >
              <X className="size-3.5 mr-1" />
              清除
            </Button>
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="overflow-auto max-h-[68vh] rounded-md border border-border bg-card"
      >
        <table
          className={cn(
            'w-full border-collapse text-xs',
            gridType === 'streamer' ? 'min-w-[1440px]' : 'min-w-[780px]',
          )}
        >
          <thead>
            <tr className="border-b border-border bg-card">
              <th className="sticky top-0 left-0 z-30 w-36 min-w-36 border-r border-border bg-card px-3 py-2 text-left text-xs font-semibold text-muted-foreground">
                {gridType === 'streamer' ? '直播间 / 时段' : '化妆间 / 档位'}
              </th>
              {timeSlots.map((slot, colIdx) => {
                const isCurrentHour = colIdx === currentHour;
                return (
                  <th
                    key={slot.label}
                    data-matrix-header-col={colIdx}
                    className={cn(
                      'sticky top-0 z-20 border-r border-border/70 bg-card px-1.5 py-2 text-center text-xs font-semibold tabular-nums whitespace-nowrap',
                      gridType === 'streamer' ? 'min-w-[54px]' : 'min-w-[120px]',
                      isCurrentHour
                        ? 'border-b-2 border-tone-current-500 text-tone-current-600 font-bold'
                        : 'text-muted-foreground',
                    )}
                  >
                    {slot.label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rooms.map((room) => (
              <MatrixRoomRow
                key={room.id}
                room={room}
                gridType={gridType}
                date={date}
                slotCount={slotCount}
                cellsByCol={roomCellsMap.get(room.id) ?? []}
                maintenanceBlocks={maintenanceBlocks}
                isAdmin={isAdmin}
                canCreateLive={canCreateLive}
                roomBookable={bookableRoomIds.has(room.id)}
                bookableRoomsLoading={bookableRoomsLoading}
                selectedRangeForRoom={
                  activeHighlight && activeHighlight.roomId === room.id
                    ? { minCol: activeHighlight.minCol, maxCol: activeHighlight.maxCol }
                    : null
                }
                onCellPointerDown={handleCellPointerDown}
                onCellPointerEnter={handleCellPointerEnter}
                onOpenEdit={onOpenEdit}
                onOpenFeedback={onOpenFeedback}
              />
            ))}
          </tbody>
        </table>
      </div>

      {canCreateLive && (
        <p className="text-xs text-muted-foreground">
          提示：按住同一房间行的空白时段横向拖选可快速发起直约；灰色不可点单元格表示当前账号无该房预约权限。
        </p>
      )}
    </div>
  );
};
