import dayjs from 'dayjs';
import { AlertTriangle, Loader2, Lock, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { BookingSlotItem } from '@shared/live-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import type { BookingType } from '@shared/api.interface';

const HOURS = Array.from({ length: 24 }, (_, i) => i);

const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  streamer: '主播直播',
  trial: '新人试播',
  debug: '灯光调试彩排',
};

export type SlotCellState =
  | 'booked'
  | 'selected'
  | 'available'
  | 'closed'
  | 'maintenance'
  /** 占用/维保数据没能加载成功：既不能当"可约"，也不能当"已关闭" */
  | 'unknown';

interface RoomSlotGridProps {
  gridLoading: boolean;
  previewDate: Date | null;
  totalSelectedHours: number;
  intervalCount: number;
  hasConflict: boolean;
  cellState: (hour: number) => SlotCellState;
  bookingAt: (hour: number) => BookingSlotItem | undefined;
  maintenanceAt: (hour: number) => MaintenanceBlock | undefined;
  onCellClick: (hour: number) => void;
  onApplyPreset: (preset: number[]) => void;
  onClear: () => void;
}

/** 直播间 24 小时时段网格：状态着色 + 快捷预设 + 图例 */
export function RoomSlotGrid({
  gridLoading,
  previewDate,
  totalSelectedHours,
  intervalCount,
  hasConflict,
  cellState,
  bookingAt,
  maintenanceAt,
  onCellClick,
  onApplyPreset,
  onClear,
}: RoomSlotGridProps) {
  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-sm font-semibold text-foreground">
            时段选择
            {previewDate ? ` · ${dayjs(previewDate).format('MM-DD')}` : ''}
          </h3>
          {totalSelectedHours > 0 && (
            <span
              className={cn(
                'text-xs tabular-nums px-2 py-0.5 rounded border',
                hasConflict
                  ? 'text-destructive bg-destructive/10 border-destructive/30'
                  : 'text-primary bg-primary/10 border-primary/20 font-semibold',
              )}
            >
              已选 {totalSelectedHours} 小时 · {intervalCount} 个时段
              {hasConflict ? '（预览日含已约时段，提交时冲突日将自动跳过）' : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="relative h-7 px-2.5 text-xs font-medium transition-colors duration-150 before:absolute before:-inset-2 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={() => onApplyPreset([9, 10, 11])}
            aria-label="快速选择早班时段：09点至12点"
          >
            早班 (09-12)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="relative h-7 px-2.5 text-xs font-medium transition-colors duration-150 before:absolute before:-inset-2 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={() => onApplyPreset([13, 14, 15, 16])}
            aria-label="快速选择午班时段：13点至17点"
          >
            午班 (13-17)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="relative h-7 px-2.5 text-xs font-medium transition-colors duration-150 before:absolute before:-inset-2 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={() => onApplyPreset([18, 19, 20, 21])}
            aria-label="快速选择晚班时段：18点至22点"
          >
            晚班 (18-22)
          </Button>
          {totalSelectedHours > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="relative h-7 px-2 text-xs text-muted-foreground hover:text-foreground before:absolute before:-inset-2 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              onClick={onClear}
              aria-label="清空已选时段"
            >
              清空时段
            </Button>
          )}
        </div>
      </div>
      {gridLoading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground">
          <Loader2 className="size-4 animate-spin mr-2" /> 加载中…
        </div>
      ) : (
        <div className="grid grid-cols-4 md:grid-cols-6 auto-rows-fr gap-1.5">
          {HOURS.map((hour) => {
            const state = cellState(hour);
            const booking = bookingAt(hour);
            const mnt = maintenanceAt(hour);
            const maintenanceTip =
              state === 'maintenance' && mnt
                ? `${mnt.roomName} ${formatMaintenanceRange(mnt.startMinute, mnt.endMinute)} ${MAINTENANCE_TYPE_LABELS[mnt.maintenanceType]}：${mnt.reason}${mnt.contactPerson ? `（负责人：${mnt.contactPerson}）` : ''}`
                : undefined;
            const stateLabel =
              state === 'available'
                ? '空闲可预约'
                : state === 'booked'
                  ? `已被${booking?.streamerNickname ?? '其他主播'}预约`
                  : state === 'selected'
                    ? '已勾选'
                    : state === 'maintenance'
                      ? `维保中：${mnt?.reason ?? ''}`
                      : state === 'unknown'
                        ? '占用状态未知，暂不可预约'
                        : '时段已关闭不可预约';

            const cellButton = (
              <button
                type="button"
                disabled={state === 'closed' || state === 'maintenance' || state === 'unknown'}
                aria-disabled={state === 'closed' || state === 'maintenance' || state === 'unknown'}
                aria-label={`${String(hour).padStart(2, '0')}:00-${String(hour + 1).padStart(2, '0')}:00，状态：${stateLabel}`}
                onClick={() => onCellClick(hour)}
                className={cn(
                  'w-full h-full rounded-md border p-1.5 min-h-[64px] flex flex-col text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
                  state === 'available' && 'bg-card border-border hover:border-tone-neutral-400',
                  state === 'booked' && 'bg-tone-confirmed-50/75 border-tone-confirmed-200 text-tone-confirmed-950 hover:border-tone-confirmed-500/60',
                  state === 'selected' && 'bg-primary border-primary text-primary-foreground font-medium',
                  state === 'closed' && 'bg-tone-neutral-100/90 border-dashed border-tone-neutral-300 text-tone-neutral-600 cursor-not-allowed',
                  state === 'maintenance' && 'maintenance-stripes border-tone-neutral-300 text-tone-neutral-700 cursor-not-allowed',
                  state === 'unknown' && 'bg-tone-neutral-100/90 border-dashed border-tone-neutral-300 text-tone-neutral-600 cursor-not-allowed',
                )}
              >
                <span
                  className={cn(
                    'text-xs tabular-nums font-medium',
                    state === 'selected'
                      ? 'text-primary-foreground/90'
                      : state === 'closed'
                        ? 'text-tone-neutral-600'
                        : 'text-muted-foreground',
                  )}
                >
                  {`${String(hour).padStart(2, '0')}:00-${String(hour + 1).padStart(2, '0')}:00`}
                </span>
                {state === 'booked' && booking && (
                  <div className="mt-0.5 overflow-hidden">
                    <div className="text-xs font-medium truncate">
                      {booking.bookingType === 'debug'
                        ? BOOKING_TYPE_LABELS[booking.bookingType] ?? booking.streamerNickname
                        : booking.streamerNickname}
                    </div>
                    {booking.bookingType !== 'debug' && booking.compositeScore !== null && (
                      <div className="text-xs tabular-nums text-tone-confirmed-800 truncate">评分 {booking.compositeScore}</div>
                    )}
                  </div>
                )}
                {state === 'selected' && <span className="text-xs mt-0.5">已选</span>}
                {state === 'closed' && (
                  <span className="text-xs mt-0.5 inline-flex items-center gap-1 font-medium text-tone-neutral-600">
                    <Lock className="size-3 text-muted-foreground" /> 已关闭
                  </span>
                )}
                {state === 'maintenance' && (
                  <span className="text-xs mt-0.5 inline-flex items-center gap-1 font-medium text-tone-neutral-700 truncate max-w-full">
                    <Wrench className="size-3 shrink-0 text-tone-neutral-600" />
                    <span className="truncate">{mnt?.reason || '维保中'}</span>
                  </span>
                )}
                {state === 'unknown' && (
                  <span className="text-xs mt-0.5 inline-flex items-center gap-1 font-medium text-tone-neutral-600">
                    <AlertTriangle className="size-3 text-tone-neutral-600" /> 状态未知
                  </span>
                )}
              </button>
            );

            if (maintenanceTip) {
              return (
                <Tooltip key={hour}>
                  <TooltipTrigger asChild>
                    <span className="flex h-full">{cellButton}</span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">{maintenanceTip}</TooltipContent>
                </Tooltip>
              );
            }
            return <span key={hour} className="flex h-full">{cellButton}</span>;
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded bg-card border border-border" />
          可约
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded bg-tone-confirmed-50/75 border border-tone-confirmed-200" />
          已约
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded bg-primary border border-primary" />
          已选
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded bg-tone-neutral-100/90 border border-dashed border-tone-neutral-300" />
          已关闭
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded maintenance-stripes border border-tone-neutral-300" />
          维保中
        </span>
        <span className="ml-auto">多日批量预约自动跳过冲突时段</span>
      </div>
    </div>
  );
}
