import React, { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { Loader2, RefreshCw, ChevronDown, AlertTriangle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { DateField } from '@/components/date-field';
import { FieldChip } from '@/components/business-ui/field-chip';
import { DataTable } from '@/components/business-ui/data-table';
import { SegmentedControl } from '@/components/segmented-control';
import { HintTooltip } from '@/components/hint-tooltip';
import {
  useDashboard,
  useSyncInfo,
  useSyncWarehouseScores,
} from '@/api/admin-panel-queries';
import OperatorGroupSection from './OperatorGroupSection';
import { StreamerRankBoard } from './StreamerRankBoard';
import {
  buildPeriodPresets,
  buildRankingColumns,
  dailyStatsColumns,
  type PeriodPresetKey,
} from './dashboard-columns';
import { useMyRoles } from '@/hooks/use-user-profile';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { getBeijingDateStr } from '@shared/booking-window';
import { cn } from '@/lib/utils';

const Dashboard: React.FC = () => {
  const [startDateStr, setStartDateStr] = useState<string>('');
  const [endDateStr, setEndDateStr] = useState<string>('');
  // 视图切换：主播评分表 / 流水·时长排名（并列层级，二选一展示）
  const [viewMode, setViewMode] = useState<'score' | 'rank'>('score');
  const [streamerCollapsed, setStreamerCollapsed] = useState(false);
  const { roles, permissions } = useMyRoles();
  const isAdmin = roles.includes('admin');
  const canViewRank = permissions.includes('schedule.read');
  const effectiveViewMode = canViewRank ? viewMode : 'score';
  const todayStr = getBeijingDateStr();
  const periodPresets = useMemo(() => buildPeriodPresets(todayStr), [todayStr]);

  const { data, isLoading, isError, refetch } = useDashboard(startDateStr, endDateStr);
  const syncInfoQuery = useSyncInfo(isAdmin);
  // 月流水口径是上一个自然月，标注月份避免被当成本月流水
  const revenueMonthLabel = data?.revenueMonth
    ? `${Number(data.revenueMonth.slice(5))}月 `
    : '';
  const rankingColumns = useMemo(
    () => buildRankingColumns(revenueMonthLabel),
    [revenueMonthLabel],
  );
  const syncMutation = useSyncWarehouseScores();
  const syncing = syncMutation.isPending;

  const syncInfo = isAdmin ? syncInfoQuery.data : undefined;
  const failedDatasets = (syncInfo?.datasets ?? []).filter(
    (d) => d.status === 'failed',
  );
  const syncSummaryTooltip = syncInfo
    ? syncInfo.datasets
        .map(
          (d) =>
            `${d.dataset}：${d.status === 'failed' ? '失败' : d.status === 'success' ? '正常' : '未同步'}${
              d.lastSyncTime ? `（${dayjs(d.lastSyncTime).format('MM-DD HH:mm')}）` : ''
            }${d.message ? ` · ${d.message}` : ''}`,
        )
        .join('\n')
    : undefined;

  const runWarehouseSync = async () => {
    try {
      const result = await syncMutation.mutateAsync();
      if (!result.accepted) {
        toast.warning(result.message);
      } else if (result.completed) {
        toast.success('数仓同步完成，看板已刷新');
      } else {
        toast.info('同步已在后台执行，稍后刷新查看结果');
      }
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '数仓同步失败，请重试'));
    }
  };

  return (
    <div className="space-y-3.5">
      <OperatorGroupSection />

      <Card className="rounded-lg">
        <CardHeader className="flex flex-row items-center justify-between p-4 pb-2 gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <CardTitle className="text-base font-bold">
              <button
                type="button"
                aria-expanded={!streamerCollapsed}
                aria-controls="dashboard-streamer-panel"
                onClick={() => setStreamerCollapsed((v) => !v)}
                className="inline-flex items-center gap-1 rounded-sm cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              >
                主播数据
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    'w-4 h-4 text-muted-foreground transition-transform',
                    streamerCollapsed ? '-rotate-90' : '',
                  )}
                />
              </button>
            </CardTitle>
            <SegmentedControl<'score' | 'rank'>
              ariaLabel="主播数据视图"
              value={effectiveViewMode}
              onChange={setViewMode}
              options={
                canViewRank
                  ? [
                      { value: 'score', label: '主播评分表' },
                      { value: 'rank', label: '流水 / 时长排名' },
                    ]
                  : [{ value: 'score', label: '主播评分表' }]
              }
            />
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2.5 flex-wrap">
              {syncInfo && (
                <HintTooltip
                  content={syncSummaryTooltip}
                  contentClassName="whitespace-pre-line"
                >
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-default">
                    <span className="tabular-nums">
                      {syncInfo.lastSyncTime
                        ? `上次同步 ${dayjs(syncInfo.lastSyncTime).format('MM-DD HH:mm')}`
                        : '尚未同步数仓'}
                    </span>
                    {failedDatasets.length > 0 && (
                      <FieldChip family="breach" className="text-xs font-semibold">
                        <AlertTriangle className="size-3" />
                        {failedDatasets.length} 项异常
                      </FieldChip>
                    )}
                  </div>
                </HintTooltip>
              )}
              <Button
                variant="outline"
                size="sm"
                className="rounded-md h-8 text-xs font-medium"
                onClick={() => void runWarehouseSync()}
                disabled={syncing}
              >
                {syncing ? (
                  <Loader2 className="size-3.5 mr-1 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5 mr-1" />
                )}
                同步数仓
              </Button>
            </div>
          )}
        </CardHeader>
        <div
          id="dashboard-streamer-panel"
          inert={streamerCollapsed}
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-150 ease-out',
            streamerCollapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
          )}
        >
          <div className="overflow-hidden">
          <CardContent className="p-4 pt-0">
            {effectiveViewMode === 'score' ? (
              <DataTable
                columns={rankingColumns}
                data={Array.isArray(data?.rankings) ? data.rankings : []}
                rowKey={(item) => item.sphId}
                isLoading={isLoading}
                loadingRows={4}
                error={isError ? new Error('主播评分数据加载失败') : undefined}
                onRetry={() => refetch()}
                emptyTitle="暂无评分数据"
                emptyCompact
              />
            ) : (
              <StreamerRankBoard />
            )}
            {data && !isLoading && (
              <div className="mt-8 pt-6 border-t border-border">
                <div className="flex flex-row items-center justify-between gap-2 mb-4 flex-wrap">
                  <h3 className="text-sm font-semibold text-foreground">
                    每日预约统计（仅已确认预约）
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <BookingFilterBar<PeriodPresetKey>
                      ariaLabel="快捷周期"
                      className="gap-1"
                      buttonClassName="h-8"
                      options={periodPresets}
                      value={
                        periodPresets.find(
                          (p) => p.startStr === startDateStr && p.endStr === endDateStr,
                        )?.value ?? ''
                      }
                      onChange={(presetKey: PeriodPresetKey) => {
                        const preset = periodPresets.find((p) => p.value === presetKey);
                        if (!preset) return;
                        setStartDateStr(preset.startStr);
                        setEndDateStr(preset.endStr);
                      }}
                    />
                    <DateField
                      value={startDateStr}
                      onChange={setStartDateStr}
                      placeholder="开始日期"
                      className="h-8 w-36 text-xs font-sans tabular-nums"
                    />
                    <span className="text-muted-foreground text-xs">至</span>
                    <DateField
                      value={endDateStr}
                      onChange={setEndDateStr}
                      placeholder="结束日期"
                      className="h-8 w-36 text-xs font-sans tabular-nums"
                    />
                  </div>
                </div>
                <DataTable
                  columns={dailyStatsColumns}
                  data={Array.isArray(data?.dailyStats) ? data.dailyStats : []}
                  rowKey={(s) => s.date}
                  emptyTitle="所选范围内暂无已确认预约"
                  emptyCompact
                />
              </div>
            )}
          </CardContent>
          </div>
        </div>
      </Card>
    </div>
  );
};

export default Dashboard;
