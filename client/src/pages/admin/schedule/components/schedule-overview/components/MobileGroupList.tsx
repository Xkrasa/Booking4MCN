import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { Clock, Brush, Camera, UserRound, Pencil, Trash2, Lock, Wrench } from 'lucide-react';
import { cn } from '@/lib/utils';
import { StatusDot } from '@/components/status-dot';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState } from '@/components/states';
import type { ScheduleQueryState } from '@/api/booking-queries';
import { FieldChip, type FieldChipFamily } from '@/components/business-ui/field-chip';
import type { ScheduleCell } from '@shared/admin-schedule';
import type { MaintenanceBlock } from '@shared/room-maintenance';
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
} from '@shared/schedule-board';
import { Image } from '@client/src/components/ui/image';
import { ScheduleMetricsRow } from './ScheduleMetricsRow';

interface MobileGroupListProps {
  weekDays: Dayjs[];
  timeSlotLabels: string[];
  type: 'streamer' | 'makeup';
  highlightBookingId?: string | null;
  getCell: (day: Dayjs, label: string) => ScheduleCell | undefined;
  getMaintenanceForCell: (day: Dayjs, slotIdx: number) => MaintenanceBlock | undefined;
  onOpenFeedback: (cell: ScheduleCell) => void;
  onOpenEdit?: (cell: ScheduleCell) => void;
  onOpenDelete?: (cell: ScheduleCell) => void;
  onCancelMakeup?: (cell: ScheduleCell) => void;
  isAdmin?: boolean;
  getDayStatus: (day: Dayjs) => ScheduleQueryState;
  onRetryDay: (date: string) => void;
}

const BOOKING_TYPE_TAGS: Record<string, { label: string; family: FieldChipFamily }> = {
  trial: { label: '新人试播', family: 'type-trial' },
  short_video: { label: '短视频', family: 'type-video' },
};

/** 移动端排班：与桌面紧凑看板同源（连续预约合并 + 空闲时段标注 + 维保/关闭块） */
export function MobileGroupList({
  weekDays,
  timeSlotLabels,
  type,
  highlightBookingId,
  getCell,
  getMaintenanceForCell,
  onOpenFeedback,
  onOpenEdit,
  onOpenDelete,
  onCancelMakeup,
  isAdmin = false,
  getDayStatus,
  onRetryDay,
}: MobileGroupListProps) {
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
    const associatedLabel = describeMakeupAssociatedLabel(cell, { prefixRegular: false });
    const typeTag = cell.bookingType && BOOKING_TYPE_TAGS[cell.bookingType];

    return (
      <article
        key={item.key}
        data-booking-id={cell.bookingId ?? undefined}
        onClick={() => {
          if (type === 'makeup') onOpenFeedback(cell);
        }}
        className={cn(
          'rounded-md border p-3 transition-colors space-y-2',
          isPending
            ? 'bg-tone-attention-50/80 border-tone-attention-200 text-tone-attention-950'
            : 'bg-tone-confirmed-50/60 border-tone-confirmed-200 text-tone-confirmed-950',
          type === 'makeup' && 'cursor-pointer active:bg-muted/30',
          highlighted && 'ring-2 ring-tone-confirmed-500 ring-offset-1',
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {type === 'makeup' ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="flex items-center gap-1 font-bold text-sm text-foreground">
                  <UserRound className="size-3.5 text-primary shrink-0" />
                  <span className="truncate">{associatedLabel}</span>
                </span>
                {typeTag && (
                  <FieldChip family={typeTag.family} className="text-xs font-semibold">
                    {typeTag.label}
                  </FieldChip>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                {attendance && (
                  <span
                    className={cn(
                      'size-2 rounded-full shrink-0',
                      ATTENDANCE_STATUS_TONES[attendance.status].dotClass,
                    )}
                    title={attendance.tooltip}
                  />
                )}
                <p className="truncate text-sm font-bold leading-tight text-foreground">
                  {cell.streamerNickname || '未关联主播'}
                </p>
              </div>
            )}

            <div className="mt-0.5 text-xs text-muted-foreground flex items-center gap-1.5 flex-wrap">
              {type === 'makeup' ? (
                <span>
                  妆造师：
                  <span className="font-semibold text-foreground/80">
                    {cell.streamerNickname || '未指定'}
                  </span>
                </span>
              ) : (
                cell.operatorName && (
                  <span>
                    运营：{cell.operatorName}
                    {cleanGroup ? ` · ${cleanGroup}` : ''}
                  </span>
                )
              )}
            </div>
          </div>

          <div className="shrink-0 flex items-center gap-1.5">
            {attendance && (attendance.status === 'breach' || attendance.status === 'late' || type === 'makeup') && (
              <span
                className={cn(
                  'inline-flex items-center text-xs leading-none px-1.5 py-0.5 rounded font-semibold border',
                  ATTENDANCE_STATUS_TONES[attendance.status].badgeClass,
                )}
              >
                {attendance.label}
              </span>
            )}
            <StatusDot status={isPending ? 'pending_approval' : 'confirmed'} />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
          <div className="flex items-center gap-1 text-foreground font-semibold">
            <Clock className="size-3 text-muted-foreground/75" />
            <span>{timeRange.timeText}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {type === 'streamer' && (
              <span className="px-1.5 py-0.5 rounded bg-background/80 border border-border/70 text-xs font-semibold text-foreground">
                {timeRange.durationTag}
              </span>
            )}
            <span
              className={cn(
                'rounded px-1.5 py-0.5 text-xs font-semibold border',
                isPending
                  ? 'bg-tone-attention-100/90 border-tone-attention-200 text-tone-attention-800'
                  : 'bg-background/80 border-border/70 text-foreground',
              )}
            >
              {isPending ? '待审核' : '已确认'}
            </span>
          </div>
        </div>

        {type === 'streamer' && (
          <div className="space-y-0.5">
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

        {type === 'streamer' && (
          <ScheduleMetricsRow metrics={metrics} className="pt-1 border-t border-border/50" />
        )}

        {type === 'makeup' && (
          <div className="pt-2 border-t border-border/50 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFeedback(cell);
                }}
                className={cn(
                  'flex items-center gap-2 p-1.5 rounded-md border text-xs transition-colors duration-150 cursor-pointer',
                  cell.makeupEffectImage
                    ? 'bg-background/80 border-border/80'
                    : 'bg-primary/5 border-dashed border-primary/30',
                )}
              >
                {cell.makeupEffectImage ? (
                  <>
                    <Image
                      src={cell.makeupEffectImage}
                      alt="妆造图"
                      className="size-8 rounded-md object-cover border shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground">妆造图</div>
                      <div className="text-xs text-tone-ok-600">已上传</div>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-1.5 text-primary font-medium w-full justify-center py-1">
                    <Brush className="size-3.5" />
                    <span className="text-xs font-semibold">+ 传妆造图</span>
                  </div>
                )}
              </div>
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFeedback(cell);
                }}
                className={cn(
                  'flex items-center gap-2 p-1.5 rounded-md border text-xs transition-colors duration-150 cursor-pointer',
                  cell.onscreenImage
                    ? 'bg-background/80 border-border/80'
                    : 'bg-muted/30 border-dashed border-border',
                )}
              >
                {cell.onscreenImage ? (
                  <>
                    <Image
                      src={cell.onscreenImage}
                      alt="上镜图"
                      className="size-8 rounded-md object-cover border shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground">上镜图</div>
                      <div className="text-xs text-tone-ok-600">已上传</div>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-1.5 text-muted-foreground font-medium w-full justify-center py-1">
                    <Camera className="size-3.5" />
                    <span className="text-xs">+ 传上镜图</span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs font-semibold text-primary rounded-md px-2.5"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFeedback(cell);
                }}
              >
                <Brush className="size-3 mr-1" />
                反馈 / 考勤
              </Button>
              {isAdmin && onCancelMakeup && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs text-destructive hover:bg-destructive/10 rounded-md px-2"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelMakeup(cell);
                  }}
                >
                  取消
                </Button>
              )}
            </div>
          </div>
        )}

        {type === 'streamer' && isAdmin && (
          <div className="pt-1.5 border-t border-border/50 flex items-center justify-end gap-1.5">
            {onOpenEdit && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs font-medium rounded-md"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenEdit(cell);
                }}
              >
                <Pencil className="size-3 mr-1" />
                编辑
              </Button>
            )}
            {onOpenDelete && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs text-destructive hover:bg-destructive/10 rounded-md border-destructive/30"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDelete(cell);
                }}
              >
                <Trash2 className="size-3 mr-1" />
                删除
              </Button>
            )}
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="space-y-4 p-3 md:hidden">
      {weekDays.map((d) => {
        const dayKey = d.format('YYYY-MM-DD');
        const weekday = SCHEDULE_WEEKDAYS[d.day() === 0 ? 6 : d.day() - 1];
        const isToday = d.isSame(dayjs(), 'day');
        const status = getDayStatus(d);
        const summary =
          status === 'unknown'
            ? null
            : buildDayBoardSummary({
                timeSlotLabels,
                type,
                getCellAtSlot: (label: string) => getCell(d, label),
                getMaintenanceAtSlot: (slotIdx: number) => getMaintenanceForCell(d, slotIdx),
              });

        return (
          <section
            key={dayKey}
            data-schedule-day-error={status === 'unknown' ? dayKey : undefined}
            className="rounded-lg border border-border bg-card shadow-2xs overflow-hidden"
          >
            <header
              className={cn(
                'flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2 bg-muted/20',
                isToday && 'bg-accent/40',
              )}
            >
              <div className="flex items-baseline gap-1.5">
                <span className="text-sm font-bold tabular-nums text-foreground">
                  {d.format('MM/DD')}
                </span>
                <span className="text-xs font-medium text-muted-foreground">{weekday}</span>
                {isToday && (
                  <span className="rounded border border-primary/30 bg-primary/10 px-1.5 text-xs font-semibold text-primary">
                    今天
                  </span>
                )}
              </div>
              <span className="text-xs font-semibold tabular-nums text-muted-foreground">
                {status === 'unknown'
                  ? '数据不可用'
                  : summary && summary.bookingCount > 0
                    ? type === 'streamer'
                      ? `${summary.bookingCount} 场 · ${summary.totalHours}h`
                      : `${summary.bookingCount} 场`
                    : '暂无排班'}
              </span>
            </header>

            {status === 'unknown' ? (
              <ErrorState
                className="py-5"
                title="该日数据不可用"
                description="排班或维保信息加载失败，已暂停该日操作"
                onRetry={() => onRetryDay(dayKey)}
              />
            ) : !summary || summary.items.length === 0 ? (
              <EmptyState compact className="m-2.5" title="该日期暂无排班记录" />
            ) : (
              <div className="p-2.5 space-y-2">
                {summary.items.map((item) => {
                  if (item.kind === 'booking') return renderBookingCard(item);
                  if (item.kind === 'maintenance') {
                    const mnt = describeMaintenanceBlock(item.maintenance);
                    const rangeText =
                      type === 'streamer'
                        ? `${formatScheduleHour(item.startSlotIdx)}–${formatScheduleHour(item.endSlotIdx)}`
                        : item.slotLabel;
                    return (
                      <div
                        key={item.key}
                        className="maintenance-stripes rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between gap-2"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium text-foreground truncate">
                          {mnt.isLeave ? (
                            <Lock className="size-3.5 shrink-0 text-muted-foreground/80" />
                          ) : (
                            <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate">{mnt.displayLabel}</span>
                        </span>
                        <span className="shrink-0 tabular-nums">
                          {rangeText}
                          {type === 'streamer' ? ` · ${item.span}h` : ''}
                        </span>
                      </div>
                    );
                  }
                  if (item.kind === 'closed') {
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 rounded-md border border-dashed border-tone-neutral-300 bg-tone-neutral-100/90 px-3 py-1.5 text-xs text-tone-neutral-600 tabular-nums"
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
                      className="flex items-center justify-between gap-2 rounded border border-dashed border-border/80 px-2.5 py-1.5 text-xs text-muted-foreground tabular-nums"
                    >
                      <span>
                        空闲 {formatScheduleHour(item.startHour)}–{formatScheduleHour(item.endHour)}
                      </span>
                      <span>{item.hours}h</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
