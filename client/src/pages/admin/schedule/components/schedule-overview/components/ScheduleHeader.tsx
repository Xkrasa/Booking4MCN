import React, { useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { Check, ChevronLeft, ChevronRight, Download, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { StreamerSearchBox } from '../StreamerSearchBox';
import { SegmentedControl } from '@/components/segmented-control';
import { HintTooltip } from '@/components/hint-tooltip';
import { FieldChip } from '@/components/business-ui/field-chip';
import { cn } from '@/lib/utils';
import type { ScheduleRoomItem, StreamerSearchItem } from '@shared/admin-schedule';
import type { ScheduleViewMode } from '../hooks/useScheduleData';

export interface ScheduleHeaderProps {
  weekStart: Dayjs;
  weekDays: Dayjs[];
  matrixDate: string;
  viewMode: ScheduleViewMode;
  type: 'streamer' | 'makeup' | 'debug';
  isAdmin: boolean;
  /** 调试视图可见性（管理员或运营）；未传时回落到 `isAdmin` */
  canViewDebug?: boolean;
  gridType: 'streamer' | 'makeup';
  rooms: ScheduleRoomItem[];
  selectedRoomId: string | null;
  selectedRoomName: string | undefined;
  weekStartKey: string;
  onSetViewMode: (mode: ScheduleViewMode) => void;
  onSetType: (type: 'streamer' | 'makeup' | 'debug') => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onGoToCurrentWeek: () => void;
  onPrevMatrixDate: () => void;
  onNextMatrixDate: () => void;
  onGoToTodayMatrixDate: () => void;
  onSelectRoom: (roomId: string) => void;
  onLocateBooking: (booking: StreamerSearchItem) => void;
  onExportCsv: () => void;
  onPrint: () => void;
}

export const ScheduleHeader: React.FC<ScheduleHeaderProps> = ({
  weekStart,
  weekDays,
  matrixDate,
  viewMode,
  type,
  isAdmin,
  canViewDebug = isAdmin,
  gridType,
  rooms,
  selectedRoomId,
  selectedRoomName,
  weekStartKey,
  onSetViewMode,
  onSetType,
  onPrevWeek,
  onNextWeek,
  onGoToCurrentWeek,
  onPrevMatrixDate,
  onNextMatrixDate,
  onGoToTodayMatrixDate,
  onSelectRoom,
  onLocateBooking,
  onExportCsv,
  onPrint,
}) => {
  const [roomSelectOpen, setRoomSelectOpen] = useState(false);

  return (
    <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 flex-wrap">
        <h2 className="text-base font-bold tracking-tight text-foreground whitespace-nowrap shrink-0">
          排班日历
        </h2>

        <SegmentedControl<'streamer' | 'makeup' | 'debug'>
          ariaLabel="排班日历域切换"
          value={type}
          onChange={onSetType}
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

        {viewMode !== 'matrix' && (
          <Popover open={roomSelectOpen} onOpenChange={setRoomSelectOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 text-xs min-w-[140px] justify-between gap-1.5 font-medium">
                <span className="truncate">
                  {selectedRoomName ?? (gridType === 'streamer' ? '选择直播间' : '选择化妆间')}
                </span>
                {rooms.find((r) => r.id === selectedRoomId)?.active === false && (
                  <FieldChip family="neutral" className="py-0 text-xs">
                    已停用
                  </FieldChip>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-60 p-1" align="start">
              <div className="space-y-0.5 max-h-72 overflow-y-auto">
                {rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => {
                      onSelectRoom(room.id);
                      setRoomSelectOpen(false);
                    }}
                    className={cn(
                      'w-full text-left px-2.5 py-1.5 rounded-md text-xs transition-colors flex items-center justify-between gap-2',
                      selectedRoomId === room.id
                        ? 'bg-accent font-semibold text-accent-foreground'
                        : 'hover:bg-muted/60 text-muted-foreground',
                    )}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate">{room.name}</span>
                      {room.active === false && (
                        <FieldChip family="neutral" className="py-0 text-xs">
                          已停用
                        </FieldChip>
                      )}
                    </span>
                    {selectedRoomId === room.id && <Check className="size-3 shrink-0 text-primary" />}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {viewMode === 'matrix' ? (
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={onPrevMatrixDate}
              aria-label="上一天"
              className="h-8 px-2"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </Button>
            <HintTooltip content="返回今天">
              <Button
                variant="outline"
                size="sm"
                onClick={onGoToTodayMatrixDate}
                className="h-8 px-2.5 text-xs font-semibold tabular-nums whitespace-nowrap"
              >
                {dayjs(matrixDate).format('YYYY.MM.DD')}
              </Button>
            </HintTooltip>
            <Button
              variant="outline"
              size="sm"
              onClick={onNextMatrixDate}
              aria-label="下一天"
              className="h-8 px-2"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={onPrevWeek}
              aria-label="上一周"
              className="h-8 px-2"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </Button>
            <HintTooltip content="返回本周">
              <Button
                variant="outline"
                size="sm"
                onClick={onGoToCurrentWeek}
                className="h-8 px-2.5 text-xs font-semibold tabular-nums whitespace-nowrap"
              >
                {`${weekStart.format('YYYY.MM.DD')} – ${weekDays[6].format('YYYY.MM.DD')}`}
              </Button>
            </HintTooltip>
            <Button
              variant="outline"
              size="sm"
              onClick={onNextWeek}
              aria-label="下一周"
              className="h-8 px-2"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        )}

        <SegmentedControl<ScheduleViewMode>
          ariaLabel="日历视图模式"
          value={viewMode}
          onChange={onSetViewMode}
          options={[
            { value: 'board', label: '紧凑看板' },
            { value: 'matrix', label: '全房日矩阵' },
            { value: 'cards', label: '主播关联日程' },
          ]}
        />

        {gridType === 'streamer' && isAdmin && viewMode !== 'matrix' && (
          <StreamerSearchBox
            weekStartKey={weekStartKey}
            onLocate={onLocateBooking}
          />
        )}

        <div className="flex items-center gap-1 print:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onExportCsv}
            className="h-8 px-2.5 text-xs gap-1"
            aria-label="导出排班 CSV"
          >
            <Download className="size-3.5" />
            <span className="hidden sm:inline">导出 CSV</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onPrint}
            className="h-8 px-2.5 text-xs gap-1"
            aria-label="打印排班"
          >
            <Printer className="size-3.5" />
            <span className="hidden sm:inline">打印</span>
          </Button>
        </div>
      </div>
    </div>
  );
};
