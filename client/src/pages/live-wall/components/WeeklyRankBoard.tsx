import { useState } from 'react';
import { AsyncPanelShell } from '@/components/states';
import { cn } from '@/lib/utils';
import { StreamerWeekInline } from '@/components/schedule/StreamerWeekInline';
import { useLiveWallWeeklyRank } from '@/api/live-wall';
import { formatMoney } from '../format';
import { STREAMER_RANK_METRIC_LABELS } from '@shared/streamer-rank';
import type {
  LiveWallWeeklyRankItem,
  LiveWallWeeklyRankMetric,
  LiveWallWeeklyRankResponse,
} from '@shared/live-wall';

/**
 * 大屏子页「本周榜单」：流水排名与时长排名左右并排同屏展示。
 *
 * 口径（ADR-0025）：上榜资格 = 本周有有效预约的主播；排名依据 = 数仓实播聚合。
 * 数仓不可用 → 「数据源不可用」横幅 + 空榜，绝不折算。
 * 两栏各自独立维护行内展开状态（复用 `StreamerWeekInline`）。
 */

/** 前三名徽标配色与排班总览周期榜一致：金 / 银 / 铜，其余中性 */
function rankBadgeClass(rank: number): string {
  if (rank === 1) return 'bg-tone-attention-100 text-tone-attention-800';
  if (rank === 2) return 'bg-muted-foreground/20 text-muted-foreground';
  if (rank === 3) return 'bg-primary/20 text-primary';
  return 'bg-muted text-muted-foreground';
}

function primaryText(item: LiveWallWeeklyRankItem, metric: LiveWallWeeklyRankMetric): string {
  if (metric === 'revenue') return formatMoney(item.revenue, true);
  return item.duration === null ? '—' : `${item.duration.toFixed(1)}h`;
}

function secondaryText(item: LiveWallWeeklyRankItem, metric: LiveWallWeeklyRankMetric): string {
  if (metric === 'revenue') {
    return item.duration === null ? '时长 —' : `时长 ${item.duration.toFixed(1)}h`;
  }
  return item.revenue === null ? '流水 —' : `流水 ${formatMoney(item.revenue)}`;
}

interface RankColumnProps {
  title: string;
  metric: LiveWallWeeklyRankMetric;
  data: LiveWallWeeklyRankResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
}

function RankColumn({
  title,
  metric,
  data,
  isLoading,
  isError,
  isFetching,
  onRetry,
}: RankColumnProps) {
  const [expandedSphId, setExpandedSphId] = useState<string | null>(null);
  const items = data?.items ?? [];

  return (
    <section className="flex flex-col rounded-lg border border-border bg-card p-3.5 shadow-2xs space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-bold tracking-tight text-foreground">{title}</h2>
          {data && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {data.items.length} 人
            </span>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          按「{STREAMER_RANK_METRIC_LABELS[metric]}」排序 · 次列为
          {STREAMER_RANK_METRIC_LABELS[metric === 'revenue' ? 'duration' : 'revenue']}
        </span>
      </header>

      {data?.degraded && (
        <p className="rounded-md border border-tone-attention-200 bg-tone-attention-50 px-3 py-2 text-xs font-medium text-tone-attention-800">
          数据源不可用：数仓未连通，榜单暂时取不到数据。这里不做任何折算兜底。
        </p>
      )}

      {isError && data && (
        <p className="text-xs text-tone-attention-800">
          最新一次刷新失败，正在显示上一次成功的数据。
        </p>
      )}

      <AsyncPanelShell
        isLoading={isLoading && !data}
        isError={isError && !data}
        onRetry={onRetry}
        isEmpty={!data?.degraded && items.length === 0}
        loadingVariant="list"
        loadingRows={6}
        emptyTitle={data?.degraded ? '数据源不可用' : '本周暂无有效预约'}
        emptyDescription={
          data?.degraded
            ? undefined
            : '榜单只收当周预约过直播间的主播（含待审批）；去排班总览预约后这里会出现排名。'
        }
      >
        <div className="space-y-1.5">
          {items.map((item) => (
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
                    rankBadgeClass(item.rank),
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
                  {primaryText(item, metric)}
                </span>
                <span className="w-[92px] shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {secondaryText(item, metric)}
                </span>
              </button>

              {expandedSphId === item.sphId && data && (
                <StreamerWeekInline sphId={item.sphId} weekStart={data.weekStart} />
              )}
            </div>
          ))}
        </div>
      </AsyncPanelShell>

      {data && !data.degraded && items.length > 0 && (
        <p className="pt-1 text-right text-xs text-muted-foreground">
          更新于{' '}
          {new Date(data.metricAsOf).toLocaleTimeString('zh-CN', { hour12: false })}
          {isFetching && ' · 刷新中'}
        </p>
      )}
    </section>
  );
}

export function WeeklyRankBoard({ enabled = true }: { enabled?: boolean }) {
  const revenueQuery = useLiveWallWeeklyRank('revenue', enabled);
  const durationQuery = useLiveWallWeeklyRank('duration', enabled);
  const summaryData = revenueQuery.data ?? durationQuery.data;

  return (
    <div className="space-y-3">
      {summaryData && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
          <span className="tabular-nums">
            统计周期：{summaryData.weekStart.slice(5)} ~ {summaryData.weekEnd.slice(5)} ·
            当周预约主播 {summaryData.items.length} 人
          </span>
          {summaryData.isPartial && !summaryData.degraded && (
            <span>
              含今日未结算数据（数仓 T+1，已定稿至 {summaryData.settledThrough.slice(5)}），排名可能变动。
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <RankColumn
          title="本周流水排名"
          metric="revenue"
          data={revenueQuery.data}
          isLoading={revenueQuery.isLoading}
          isError={revenueQuery.isError}
          isFetching={revenueQuery.isFetching}
          onRetry={() => void revenueQuery.refetch()}
        />
        <RankColumn
          title="本周时长排名"
          metric="duration"
          data={durationQuery.data}
          isLoading={durationQuery.isLoading}
          isError={durationQuery.isError}
          isFetching={durationQuery.isFetching}
          onRetry={() => void durationQuery.refetch()}
        />
      </div>
    </div>
  );
}
