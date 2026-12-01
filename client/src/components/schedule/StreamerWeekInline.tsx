import { useStreamerWeek } from '@/api/live-wall';
import { LoadingState } from '@/components/states';
import { formatHour } from '@/lib/format';

/**
 * 榜单行内展开：该主播**本周**的预约与流水（与直播大屏抽屉共用同一个接口）。
 *
 * 从 `StreamerRankBoard` 抽出，后因大屏「本周榜单」子页也需要它，迁到
 * `components/schedule/`（两个页面的中立位置）；取数与三态自成一体，
 * 与榜单的维度/指标切换无关。
 */
export function StreamerWeekInline({
  sphId,
  weekStart,
}: {
  sphId: string;
  weekStart: string;
}) {
  const { data, isLoading, isError, refetch } = useStreamerWeek(sphId, weekStart);

  if (isLoading) {
    return (
      <div className="mt-1 rounded-md border border-border/60 bg-background p-2">
        <LoadingState variant="list" rows={2} />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="mt-1 flex items-center gap-2 rounded-md border border-border/60 bg-background px-3 py-2 text-xs text-muted-foreground">
        本周预约加载失败
        <button
          type="button"
          onClick={() => void refetch()}
          className="underline transition-colors hover:text-foreground"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="mt-1 rounded-md border border-border/60 bg-background px-3 py-2.5">
      <div className="flex items-center gap-4 pb-1.5 text-xs font-medium text-muted-foreground">
        <span>
          本周流水{' '}
          <span className="ml-1 text-xs font-semibold tabular-nums text-foreground">
            {data.degraded.metrics ? '—' : `¥${data.totals.revenue.toLocaleString()}`}
          </span>
        </span>
        <span>
          实播{' '}
          <span className="ml-1 text-xs font-semibold tabular-nums text-foreground">
            {data.degraded.metrics ? '—' : `${data.totals.duration.toFixed(1)}h`}
          </span>
        </span>
        <span>
          场次{' '}
          <span className="ml-1 text-xs font-semibold tabular-nums text-foreground">
            {data.totals.count}
          </span>
        </span>
        {data.degraded.metrics && (
          <span className="ml-auto text-xs font-medium text-tone-attention-800">
            实播数据暂不可用
          </span>
        )}
      </div>
      <ul className="space-y-1">
        {data.bookings.map((booking) => (
          <li key={booking.id} className="flex items-center gap-2 text-xs">
            <span className="w-11 shrink-0 tabular-nums text-xs text-muted-foreground">
              {booking.bookingDate.slice(5)}
            </span>
            <span className="w-16 shrink-0 text-xs font-medium text-foreground">
              {booking.roomName}
            </span>
            <span className="flex-1 truncate tabular-nums text-muted-foreground">
              {formatHour(booking.startHour)}–{formatHour(booking.endHour)} ·{' '}
              {booking.operatorName}
              {booking.status === 'cancelled' && ' · 已取消'}
              {booking.status === 'pending_approval' && ' · 待审批'}
            </span>
            <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
              {booking.revenue === null ? '—' : `¥${booking.revenue.toLocaleString()}`}
            </span>
          </li>
        ))}
        {data.bookings.length === 0 && (
          <li className="py-2 text-center text-xs text-muted-foreground">本周没有预约</li>
        )}
      </ul>
    </div>
  );
}
