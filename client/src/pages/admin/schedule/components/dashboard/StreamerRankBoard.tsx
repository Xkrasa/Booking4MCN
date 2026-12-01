import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { AsyncPanelShell } from '@/components/states';
import { SegmentedControl } from '@/components/segmented-control';
import { cn } from '@/lib/utils';
import { useStreamerRank } from '@/api/streamer-rank';
import { StreamerWeekInline } from '@/components/schedule/StreamerWeekInline';
import { getBeijingDateStr, getCurrentWeekMonday } from '@shared/booking-window';
import {
  STREAMER_RANK_DIMENSION_LABELS,
  STREAMER_RANK_METRIC_LABELS,
  STREAMER_RANK_UI_DIMENSIONS,
  resolveStreamerRankPeriod,
  shiftStreamerRankPeriod,
  type StreamerRankDimension,
  type StreamerRankItem,
  type StreamerRankMetric,
} from '@shared/streamer-rank';

/**
 * 「主播数据」里的周期榜：日 / 月 / 年 × 流水 / 时长。
 *
 * 两个切换器并排而不是三个 tab：一个榜只能有一个排名依据（选中的指标），另一个只作次列。
 * 点任意一行就地展开该主播**本周**的预约与流水（与直播大屏抽屉共用同一个接口），
 * 再点收起——不做跳转，是因为看榜的人常常要连着看几个主播。
 *
 * 与旧「主播周流水排名」的关系：那个榜单只统计本周有预约的主播、且数仓不可用时用
 * 「月流水 ÷ 4」折算；本榜是全量数仓口径、绝不折算。所以这里是替换，不是叠加。
 */
const DIMENSIONS = STREAMER_RANK_UI_DIMENSIONS;
const METRICS: StreamerRankMetric[] = ['revenue', 'duration'];

function periodLabel(dimension: StreamerRankDimension, start: string, end: string): string {
  if (dimension === 'day') return start;
  // 周要给出两端，否则「11-02」看不出是整周还是某一天
  if (dimension === 'week') return `${start.slice(5)} ~ ${end.slice(5)}`;
  if (dimension === 'month') return start.slice(0, 7);
  return `${start.slice(0, 4)} 年`;
}

function metricText(item: StreamerRankItem, metric: StreamerRankMetric): string {
  if (metric === 'revenue') {
    return item.revenue === null ? '—' : `¥${item.revenue.toLocaleString()}`;
  }
  return item.duration === null ? '—' : `${item.duration.toFixed(1)}h`;
}

function secondaryText(item: StreamerRankItem, metric: StreamerRankMetric): string {
  if (metric === 'revenue') {
    return item.duration === null ? '时长 —' : `时长 ${item.duration.toFixed(1)}h`;
  }
  return item.revenue === null ? '流水 —' : `流水 ¥${item.revenue.toLocaleString()}`;
}

export function StreamerRankBoard() {
  const today = useMemo(() => getBeijingDateStr(), []);
  const weekStart = useMemo(() => getCurrentWeekMonday(), []);
  const [dimension, setDimension] = useState<StreamerRankDimension>('month');
  const [metric, setMetric] = useState<StreamerRankMetric>('revenue');
  const [anchor, setAnchor] = useState(today);
  const [expandedSphId, setExpandedSphId] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useStreamerRank(dimension, metric, anchor);

  const switchDimension = (next: StreamerRankDimension) => {
    setDimension(next);
    // 换维度时回到当期：沿用上一个维度的 anchor 会落到上一个月的某一天，容易误读
    setAnchor(today);
    setExpandedSphId(null);
  };

  const period = resolveStreamerRankPeriod(dimension, anchor || today, today);
  const isCurrentPeriod = anchor === today;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl<StreamerRankDimension>
          ariaLabel="榜单时间维度"
          value={dimension}
          onChange={switchDimension}
          options={DIMENSIONS.map((item) => ({
            value: item,
            label: STREAMER_RANK_DIMENSION_LABELS[item],
          }))}
        />

        <SegmentedControl<StreamerRankMetric>
          ariaLabel="榜单排序指标"
          value={metric}
          onChange={setMetric}
          options={METRICS.map((item) => ({
            value: item,
            label: STREAMER_RANK_METRIC_LABELS[item],
          }))}
        />

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label="上一期"
            onClick={() => setAnchor(shiftStreamerRankPeriod(dimension, anchor || today, -1))}
            className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span className="min-w-[104px] text-center text-xs tabular-nums text-muted-foreground">
            {data ? periodLabel(dimension, data.periodStart, data.periodEnd) : periodLabel(dimension, period.periodStart, period.periodEnd)}
          </span>
          <button
            type="button"
            aria-label="下一期"
            onClick={() => setAnchor(shiftStreamerRankPeriod(dimension, anchor || today, 1))}
            className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronRight className="size-3.5" />
          </button>
          {!isCurrentPeriod && (
            <button
              type="button"
              onClick={() => setAnchor(today)}
              className="ml-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              回到本期
            </button>
          )}
        </div>
      </div>

      {data?.degraded && (
        <p className="rounded-md border border-tone-attention-200 bg-tone-attention-50 px-3 py-2 text-xs font-medium text-tone-attention-800">
          数仓暂不可用，当前周期榜单暂无数据。
        </p>
      )}

      {data && data.isPartial && !data.degraded && (
        <p className="text-xs text-muted-foreground">
          含今日未结算数据（数仓 T+1，已定稿至 {data.settledThrough}），排名可能变动。
        </p>
      )}

      <AsyncPanelShell
        isLoading={isLoading}
        isError={isError}
        onRetry={() => refetch()}
        isEmpty={!data || data.items.length === 0}
        loadingVariant="table"
        loadingRows={5}
        emptyTitle={data?.degraded ? '数仓暂不可用' : '该周期暂无数仓数据'}
        emptyCompact
      >
        {data && data.items.length > 0 && (
          <div className="space-y-1.5">
            {data.items.map((item) => (
              <div key={item.sphId}>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedSphId((current) => (current === item.sphId ? null : item.sphId))
                  }
                  aria-expanded={expandedSphId === item.sphId}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md border border-border/60 bg-muted/30 p-3 text-left transition-colors hover:bg-muted/50',
                    expandedSphId === item.sphId && 'border-primary/40 bg-muted/60',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold tabular-nums',
                      item.rank === 1
                        ? 'bg-tone-attention-100 text-tone-attention-800'
                        : item.rank === 2
                          ? 'bg-muted-foreground/20 text-muted-foreground'
                          : item.rank === 3
                            ? 'bg-primary/20 text-primary'
                            : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {item.rank}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold leading-tight text-foreground">
                      {item.nickname}
                    </span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {item.sphId}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
                    {metricText(item, metric)}
                  </span>
                  <span className="w-[92px] shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {secondaryText(item, metric)}
                  </span>
                </button>

                {expandedSphId === item.sphId && (
                  <StreamerWeekInline sphId={item.sphId} weekStart={weekStart} />
                )}
              </div>
            ))}
          </div>
        )}
      </AsyncPanelShell>
    </div>
  );
}
