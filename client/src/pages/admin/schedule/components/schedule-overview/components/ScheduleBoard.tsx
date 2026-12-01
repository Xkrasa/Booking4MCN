import { memo } from 'react';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { AlertTriangle, Clock, Lock, UserRound, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HintTooltip } from '@/components/hint-tooltip';
import { cn } from '@/lib/utils';
import type { ScheduleCell } from '@shared/admin-schedule';
import { resolveLiveBookingTypeLabel } from '@shared/booking-type-labels';
import type { MaintenanceBlock } from '@shared/room-maintenance';
import type { ScheduleQueryState } from '@/api/booking-queries';
import {
  ATTENDANCE_STATUS_TONES,
  SCHEDULE_WEEKDAYS,
  buildDayBoardSummary,
  describeBookingTimeRange,
  describeMaintenanceBlock,
  describeMakeupAssociatedLabel,
  describeStreamerAttendance,
  extractPositiveMetrics,
  formatCleanOperatorGroup,
  formatScheduleHour,
  type BoardBookingItem,
  type BoardMaintenanceItem,
} from '@shared/schedule-board';
import { MakeupFeedbackPhotoTiles } from './MakeupFeedbackPhotoTiles';
import { ScheduleMetricsRow } from './ScheduleMetricsRow';

export interface ScheduleBoardProps {
  weekDays: Dayjs[];
  timeSlotLabels: string[];
  type: 'streamer' | 'makeup';
  isAdmin: boolean;
  highlightBookingId: string | null;
  getCell: (day: Dayjs, label: string) => ScheduleCell | undefined;
  getMaintenanceForCell: (day: Dayjs, slotIdx: number) => MaintenanceBlock | undefined;
  getDayStatus: (day: Dayjs) => ScheduleQueryState;
  onRetryDay: (date: string) => void;
  onOpenFeedback: (cell: ScheduleCell) => void;
  onOpenEdit: (cell: ScheduleCell) => void;
  onRequestDelete: (cell: ScheduleCell) => void;
  onRequestCancelMakeup: (cell: ScheduleCell) => void;
}

/** 桌面端紧凑日历看板（7 列按日排列统一紧凑卡片 + 24h 迷你进度条） */
export const ScheduleBoard = memo(function ScheduleBoard({
  weekDays,
  timeSlotLabels,
  type,
  isAdmin,
  highlightBookingId,
  getCell,
  getMaintenanceForCell,
  getDayStatus,
  onRetryDay,
  onOpenFeedback,
  onOpenEdit,
  onRequestDelete,
  onRequestCancelMakeup,
}: ScheduleBoardProps) {
  const renderMaintenanceCard = (item: BoardMaintenanceItem) => {
    const { maintenance, startSlotIdx, endSlotIdx, span, slotLabel } = item;
    const mnt = describeMaintenanceBlock(maintenance);
    const rangeText =
      type === 'streamer'
        ? `${formatScheduleHour(startSlotIdx)}–${formatScheduleHour(endSlotIdx)}`
        : slotLabel;

    return (
      <div
        key={item.key}
        title={mnt.tooltip}
        className="maintenance-stripes rounded-md border border-border/70 px-2.5 py-2 text-xs text-muted-foreground space-y-0.5 cursor-help"
      >
        <div className="flex items-center justify-between gap-1.5 font-medium text-foreground">
          <span className="inline-flex items-center gap-1 min-w-0 truncate">
            {mnt.isLeave ? (
              <Lock className="size-3.5 shrink-0 text-muted-foreground/80" />
            ) : (
              <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{mnt.displayLabel}</span>
          </span>
          {type === 'streamer' && (
            <span className="shrink-0 tabular-nums text-muted-foreground">{span}h</span>
          )}
        </div>
        <div className="tabular-nums truncate">{rangeText}</div>
      </div>
    );
  };

  const renderBookingCard = (item: BoardBookingItem) => {
    const { cell, startSlotIdx, span, slotLabel } = item;
    const isPending = cell.status === 'pending_approval';
    const highlighted = Boolean(cell.bookingId) && highlightBookingId === cell.bookingId;

    const attendance = describeStreamerAttendance(cell);
    const timeRange = describeBookingTimeRange(cell, startSlotIdx, {
      separator: ' – ',
      nextDayPrefix: '次日 · ',
      fallbackLabel: slotLabel,
      fallbackSpan: span,
    });
    const cleanGroup = formatCleanOperatorGroup(cell.operatorGroup);
    const metrics = extractPositiveMetrics(cell);
    const leftPct = (startSlotIdx / 24) * 100;
    const widthPct = Math.max((span / 24) * 100, 4);
    const associatedLabel = describeMakeupAssociatedLabel(cell, { prefixRegular: true });

    return (
      <div
        key={item.key}
        data-booking-id={cell.bookingId ?? undefined}
        className={cn(
          'rounded-md border p-2.5 text-left transition-colors duration-150 shadow-2xs space-y-1.5',
          isPending
            ? 'bg-tone-attention-50/80 border-tone-attention-200 text-tone-attention-950'
            : 'bg-tone-confirmed-50/75 border-tone-confirmed-200 text-tone-confirmed-950',
          highlighted && 'ring-2 ring-tone-confirmed-500 ring-offset-1',
        )}
      >
        {/* 第一行：状态点 + 主播名 + 特殊类型 + 异常/待审微标 */}
        <div className="flex items-center gap-1.5 min-w-0">
          {attendance && type === 'streamer' && (
            <span
              className={cn(
                'size-2 rounded-full shrink-0',
                ATTENDANCE_STATUS_TONES[attendance.status].dotClass,
              )}
              title={attendance.tooltip}
            />
          )}
          <span
            className="font-semibold text-sm truncate flex-1 min-w-0 leading-tight text-foreground"
            title={cell.streamerNickname ?? ''}
          >
            {cell.streamerNickname}
          </span>
          {type === 'streamer' &&
            isAdmin &&
            cell.bookingType &&
            cell.bookingType !== 'streamer' && (
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                {resolveLiveBookingTypeLabel(cell.bookingType)}
              </span>
            )}
          {attendance &&
            (attendance.status === 'breach' || attendance.status === 'late') &&
            type === 'streamer' && (
              <span
                className={cn(
                  'shrink-0 inline-flex items-center text-xs leading-none px-1.5 py-0.5 rounded font-semibold border',
                  ATTENDANCE_STATUS_TONES[attendance.status].badgeClass,
                )}
                title={attendance.badgeTooltip}
              >
                {attendance.label}
              </span>
            )}
          {isPending && (
            <span className="shrink-0 inline-block text-xs leading-none text-tone-attention-800 bg-tone-attention-100/90 border border-tone-attention-200 px-1.5 py-0.5 rounded font-semibold">
              待审
            </span>
          )}
        </div>

        {/* 第二行：时段 + 时长标签 */}
        <div className="flex items-center justify-between gap-1.5 text-xs tabular-nums">
          <span className="inline-flex items-center gap-1 min-w-0 truncate font-medium text-foreground/85">
            <Clock className="size-3 shrink-0 text-muted-foreground/75" />
            <span className="truncate">{timeRange.timeText}</span>
          </span>
          {type === 'streamer' && (
            <span className="shrink-0 px-1.5 py-0.5 rounded bg-background/80 border border-border/70 text-xs font-semibold text-foreground">
              {timeRange.durationTag}
            </span>
          )}
        </div>

        {/* 直播视图：24h 迷你时间进度条（用水平比例代替整卡拉长） */}
        {type === 'streamer' && (
          <div
            className="space-y-0.5"
            title={`当日占用区间：${formatScheduleHour(startSlotIdx)}–${formatScheduleHour(startSlotIdx + span)}`}
          >
            <div className="relative h-1.5 w-full rounded-sm bg-border/60 overflow-hidden">
              <div
                className={cn(
                  'absolute top-0 bottom-0 rounded-sm',
                  isPending ? 'bg-tone-attention-500' : 'bg-tone-confirmed-500',
                )}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums leading-none">
              <span>00</span>
              <span>12</span>
              <span>24</span>
            </div>
          </div>
        )}

        {/* 运营信息 */}
        {cell.operatorName && (
          <div
            className="text-xs text-muted-foreground truncate"
            title={`运营：${cell.operatorName}${cell.operatorGroup ? `（${cell.operatorGroup}）` : ''}`}
          >
            运营：{cell.operatorName}
            {cleanGroup ? ` · ${cleanGroup}` : ''}
          </div>
        )}

        {/* 妆造视图：关联主播 + 双图槽 */}
        {type === 'makeup' && (
          <>
            <div className="flex items-center justify-between gap-1.5 text-xs font-medium text-foreground">
              <div className="flex items-center gap-1 min-w-0 truncate">
                <UserRound className="size-3.5 text-muted-foreground shrink-0" />
                <span className="truncate">{associatedLabel}</span>
              </div>
              {attendance && (
                <span
                  className={cn(
                    'shrink-0 inline-flex items-center gap-1 text-xs leading-none px-1.5 py-0.5 rounded font-semibold border',
                    ATTENDANCE_STATUS_TONES[attendance.status].badgeClass,
                  )}
                >
                  {attendance.label}
                </span>
              )}
            </div>
            <MakeupFeedbackPhotoTiles cell={cell} onOpenFeedback={onOpenFeedback} />
          </>
        )}

        {/* 直播底部：实播流水/时长 + 管理员编辑/删除 */}
        {type === 'streamer' && (
          <div className="space-y-1 pt-0.5">
            <ScheduleMetricsRow
              metrics={metrics}
              className="pt-1 border-t border-border/50"
            />
            {isAdmin && (
              <div className="flex items-center justify-end gap-1.5">
                <HintTooltip content="编辑排班">
                  <button
                    type="button"
                    onClick={() => onOpenEdit(cell)}
                    className="text-xs px-1.5 py-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-background/80 transition-colors"
                    aria-label="编辑排班"
                  >
                    编辑
                  </button>
                </HintTooltip>
                <HintTooltip content="删除排班">
                  <button
                    type="button"
                    onClick={() => onRequestDelete(cell)}
                    className="text-xs px-1.5 py-0.5 rounded text-destructive hover:bg-destructive/10 transition-colors"
                    aria-label="删除排班"
                  >
                    删除
                  </button>
                </HintTooltip>
              </div>
            )}
          </div>
        )}

        {/* 妆造底部操作 */}
        {type === 'makeup' && (
          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => onOpenFeedback(cell)}
              className="text-xs text-primary hover:text-primary/80 font-semibold transition-colors"
            >
              反馈详情
            </button>
            {isAdmin && (
              <HintTooltip content="强制取消该化妆预约（释放档位）">
                <button
                  type="button"
                  onClick={() => onRequestCancelMakeup(cell)}
                  className="text-xs px-1.5 py-0.5 rounded text-destructive hover:bg-destructive/10 transition-colors"
                  aria-label="强制取消该化妆预约（释放档位）"
                >
                  取消
                </button>
              </HintTooltip>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="hidden md:block overflow-x-auto">
      <div className="grid grid-cols-7 min-w-[1220px]">
        {weekDays.map((d: Dayjs) => {
          const dayKey = d.format('YYYY-MM-DD');
          const isToday = d.isSame(dayjs(), 'day');
          const weekday = SCHEDULE_WEEKDAYS[d.day() === 0 ? 6 : d.day() - 1];
          const isUnknown = getDayStatus(d) === 'unknown';

          const summary = isUnknown
            ? null
            : buildDayBoardSummary({
                timeSlotLabels,
                type,
                getCellAtSlot: (label: string) => getCell(d, label),
                getMaintenanceAtSlot: (slotIdx: number) => getMaintenanceForCell(d, slotIdx),
              });

          return (
            <div
              key={dayKey}
              className={cn(
                'flex flex-col border-r border-border/60 last:border-r-0 min-w-[174px]',
                isToday && 'bg-primary/[0.02]',
              )}
            >
              {/* 列头：星期 + 日期圆标 + 当日汇总 */}
              <div
                className={cn(
                  'px-2.5 py-2 border-b border-border flex items-center justify-between gap-2',
                  isToday ? 'bg-accent' : 'bg-muted/60',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">{weekday}</span>
                  <span
                    className={cn(
                      'flex size-7 items-center justify-center rounded-full text-xs font-bold tabular-nums',
                      isToday
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-foreground',
                    )}
                  >
                    {d.format('DD')}
                  </span>
                </div>
                {isUnknown ? (
                  <span className="text-xs font-semibold text-tone-attention-800">不可用</span>
                ) : summary && summary.bookingCount > 0 ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {type === 'streamer'
                      ? `${summary.bookingCount}场 · ${summary.totalHours}h`
                      : `${summary.bookingCount}场`}
                  </span>
                ) : null}
              </div>

              {/* 列体 */}
              <div className="p-2 space-y-2 flex-1 min-h-[260px]">
                {isUnknown ? (
                  <div
                    data-schedule-day-error={dayKey}
                    aria-label={`${dayKey} 排班或维保数据不可用`}
                    role="alert"
                    className="flex flex-col items-center justify-center gap-2 rounded-md border border-tone-attention-200/70 bg-tone-attention-50/60 px-3 py-8 text-center"
                  >
                    <AlertTriangle className="size-4 text-tone-attention-700" />
                    <p className="text-xs font-semibold text-tone-attention-800">
                      该日数据不可用
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => onRetryDay(dayKey)}
                    >
                      重试
                    </Button>
                  </div>
                ) : (
                  summary?.items.map((item) => {
                    if (item.kind === 'booking') return renderBookingCard(item);
                    if (item.kind === 'maintenance') return renderMaintenanceCard(item);
                    if (item.kind === 'closed') {
                      return (
                        <div
                          key={item.key}
                          className="flex items-center justify-between gap-1.5 rounded-md border border-dashed border-tone-neutral-300 bg-tone-neutral-100/90 px-2.5 py-1.5 text-xs text-tone-neutral-600 tabular-nums"
                        >
                          <span className="inline-flex items-center gap-1 font-medium">
                            <Lock className="size-3.5 text-tone-neutral-500" />
                            已关闭
                          </span>
                          <span>
                            {type === 'streamer'
                              ? `${formatScheduleHour(item.startSlotIdx)}–${formatScheduleHour(item.endSlotIdx)}`
                              : item.slotLabel}
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-1.5 rounded border border-dashed border-border/80 px-2 py-1 text-xs text-muted-foreground tabular-nums"
                      >
                        <span>
                          空闲 {formatScheduleHour(item.startHour)}–{formatScheduleHour(item.endHour)}
                        </span>
                        <span>{item.hours}h</span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
