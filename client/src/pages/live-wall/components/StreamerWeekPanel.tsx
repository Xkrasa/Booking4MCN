import { cn } from '@/lib/utils';
import { formatHour, formatMoney } from '../format';
import { LoadingState, ErrorState } from '@/components/states';
import { toBookingStatusLabel } from '@shared/booking-status-labels';
import { getBeijingDateStr } from '@shared/booking-window';
import { useStreamerWeek } from '@/api/live-wall';

function weekdayLabel(date: string): string {
  const labels = ['日', '一', '二', '三', '四', '五', '六'];
  return `周${labels[new Date(`${date}T00:00:00Z`).getUTCDay()]}`;
}

/**
 * 抽屉主体：单个主播的本周汇总 KPI + 7 天排班微格 + 逐场明细。
 */
export function StreamerWeekPanel({ sphId, weekStart }: { sphId: string; weekStart: string }) {
  const { data, isLoading, isError, refetch } = useStreamerWeek(sphId, weekStart);

  if (isLoading) {
    return (
      <div className="flex-1 p-4">
        <LoadingState variant="table" rows={4} />
      </div>
    );
  }
  if (isError) {
    return (
      <div className="flex-1 p-4">
        <ErrorState title="本周数据加载失败" onRetry={() => refetch()} />
      </div>
    );
  }
  if (!data) return <div className="flex-1" />;

  const todayStr = getBeijingDateStr();
  const days = Array.from({ length: 7 }, (_, i) => {
    const base = new Date(`${data.weekStart}T00:00:00Z`);
    base.setUTCDate(base.getUTCDate() + i);
    return base.toISOString().slice(0, 10);
  });

  return (
    <div className="flex-1 overflow-y-auto overscroll-contain">
      {/* 三列核心指标条 */}
      <dl className="grid grid-cols-3 border-b border-border bg-background/50">
        <div className="border-r border-border px-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">本周流水</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-tone-metric-revenue">
            {data.degraded.metrics ? '—' : `¥${data.totals.revenue.toLocaleString()}`}
          </dd>
        </div>
        <div className="border-r border-border px-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">本周实播</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-tone-metric-duration">
            {data.degraded.metrics ? '—' : `${data.totals.duration.toFixed(1)}h`}
          </dd>
        </div>
        <div className="px-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">预约场次</dt>
          <dd className="mt-1 flex items-baseline gap-1.5 text-lg font-semibold tabular-nums text-foreground">
            <span>{data.totals.count}</span>
            <span className="text-xs font-normal text-muted-foreground">
              / {data.totals.bookedHours}h
            </span>
          </dd>
        </div>
      </dl>

      {/* 7 天紧凑周历 */}
      <div className="grid grid-cols-7 gap-1 px-4 py-3.5">
        {days.map((date) => {
          const items = data.bookings.filter((b) => b.bookingDate === date);
          const isToday = date === todayStr;
          return (
            <div
              key={date}
              className={cn(
                'flex flex-col rounded-md border px-1 py-1.5',
                isToday
                  ? 'border-primary/50 bg-primary/[0.03] ring-1 ring-primary/15'
                  : 'border-border bg-background',
              )}
            >
              <div className="flex items-center justify-between px-0.5">
                <p className="text-xs font-medium text-muted-foreground">{weekdayLabel(date)}</p>
                {isToday && (
                  <span className="size-1.5 rounded-full bg-tone-current-500" aria-hidden="true" />
                )}
              </div>
              <p className="mt-0.5 px-0.5 text-xs font-semibold leading-tight tabular-nums text-foreground">
                {date.slice(8)}
              </p>
              <div className="mt-1.5 space-y-1">
                {items.length === 0 ? (
                  <p className="px-0.5 text-xs text-muted-foreground">—</p>
                ) : (
                  items.map((item) => (
                    <p
                      key={item.id}
                      className={cn(
                        'truncate rounded border px-0.5 py-0.5 text-center text-xs font-medium leading-tight tabular-nums',
                        item.status === 'cancelled'
                          ? 'border-border bg-muted/50 text-muted-foreground line-through'
                          : item.status === 'pending_approval'
                            ? 'border-tone-attention-200 bg-tone-attention-50 text-tone-attention-800'
                            : 'border-tone-confirmed-200 bg-tone-confirmed-50 text-tone-confirmed-950',
                      )}
                    >
                      {item.startHour}–{item.endHour % 24}
                    </p>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* 逐场明细 */}
      <div className="border-t border-border px-4 py-3.5">
        <p className="mb-2 text-xs font-semibold text-muted-foreground">逐场明细</p>
        <ul className="divide-y divide-border/60">
          {data.bookings.map((item) => {
            const cancelled = item.status === 'cancelled';
            return (
              <li
                key={item.id}
                className={cn('flex items-center gap-2.5 py-2 text-xs', cancelled && 'opacity-65')}
              >
                <span className="w-11 shrink-0 text-xs tabular-nums text-muted-foreground">
                  {item.bookingDate.slice(5)}
                </span>
                <span className="w-16 shrink-0 truncate text-xs font-medium text-foreground">
                  {item.roomName}
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground',
                    cancelled && 'line-through',
                  )}
                >
                  {formatHour(item.startHour)}–{formatHour(item.endHour)} · {item.operatorName} ·{' '}
                  {cancelled ? '已取消' : toBookingStatusLabel(item.status)}
                </span>
                <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
                  {formatMoney(item.revenue, true)}
                </span>
              </li>
            );
          })}
          {data.bookings.length === 0 && (
            <li className="py-6 text-center text-xs text-muted-foreground">本周没有预约</li>
          )}
        </ul>
        {data.degraded.metrics && (
          <p className="mt-2 text-xs text-tone-attention-800">
            实播数据暂不可用，流水与时长显示为「—」
          </p>
        )}
      </div>
    </div>
  );
}
