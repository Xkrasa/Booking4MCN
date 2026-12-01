import React, { useState } from 'react';
import { format, addDays, subDays, addWeeks, subWeeks, addMonths, subMonths } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import {
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  RotateCcw,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { AsyncPanelShell, EmptyState } from '@/components/states';
import { SegmentedControl } from '@/components/segmented-control';
import { HintTooltip } from '@/components/hint-tooltip';
import { useOperatorGroupStats } from '@/api/admin-panel-queries';
import type {
  OperatorGroupStat,
  OperatorGroupStreamer,
  OperatorGroupDimension,
} from '@shared/streamer-score';

function formatMoney(value: number): string {
  if (value >= 10000) {
    return `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万`;
  }
  return value.toLocaleString();
}

function GroupBlock({ group }: { group: OperatorGroupStat }) {
  return (
    <div className="rounded-lg bg-card border border-border p-3.5 space-y-2.5 shadow-2xs hover:border-border/80 transition-colors">
      <div className="flex items-center justify-between gap-2 flex-wrap border-b border-border/50 pb-2">
        <div className="flex items-baseline gap-2 min-w-0">
          <p className="font-bold text-sm text-foreground tracking-tight truncate">
            {group.groupName}
          </p>
          <p className="text-xs text-muted-foreground truncate">
            运营：{group.operators.join('、') || '—'}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0 font-sans text-xs tabular-nums">
          <span className="text-muted-foreground text-xs">
            主播
            <span className="font-bold text-foreground ml-1">
              {group.streamerCount}
            </span>
          </span>
          <span className="text-muted-foreground text-xs">
            流水
            <span className="font-bold text-foreground ml-1">
              ¥{formatMoney(group.totalRevenue)}
            </span>
          </span>
          <span className="text-muted-foreground text-xs">
            时长
            <span className="font-bold text-foreground ml-1">
              {group.totalDuration}h
            </span>
          </span>
        </div>
      </div>
      {group.streamers.length > 0 ? (
        <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-0.5">
          {group.streamers.map((s: OperatorGroupStreamer) => (
            <div
              key={`${s.sphId}-${s.nickname}`}
              className="flex items-center gap-3 px-2.5 py-1.5 rounded-md bg-muted/30 border border-border/60 hover:bg-muted/50 transition-colors"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold leading-tight tracking-tight text-foreground truncate">
                  {s.nickname}
                </p>
                <p className="text-xs text-muted-foreground truncate">
                  <span className="font-mono">{s.sphId}</span> · {s.operatorName}
                </p>
              </div>
              <span className="font-sans text-xs font-bold tabular-nums text-foreground shrink-0">
                ¥{s.revenue.toLocaleString()}
              </span>
              <span className="font-sans text-xs tabular-nums text-muted-foreground shrink-0 w-14 text-right">
                {s.duration}h
              </span>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState compact title="本周期暂无预约主播" />
      )}
    </div>
  );
}

const OperatorGroupSection: React.FC = () => {
  const [dimension, setDimension] = useState<OperatorGroupDimension>('week');
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const [calendarOpen, setCalendarOpen] = useState(false);

  const formattedDate = format(currentDate, 'yyyy-MM-dd');

  const { data, isLoading, isError, refetch } = useOperatorGroupStats(dimension, formattedDate);

  const handlePrev = () => {
    if (dimension === 'day') {
      setCurrentDate((prev) => subDays(prev, 1));
    } else if (dimension === 'week') {
      setCurrentDate((prev) => subWeeks(prev, 1));
    } else {
      setCurrentDate((prev) => subMonths(prev, 1));
    }
  };

  const handleNext = () => {
    if (dimension === 'day') {
      setCurrentDate((prev) => addDays(prev, 1));
    } else if (dimension === 'week') {
      setCurrentDate((prev) => addWeeks(prev, 1));
    } else {
      setCurrentDate((prev) => addMonths(prev, 1));
    }
  };

  const handleResetToday = () => {
    setCurrentDate(new Date());
  };

  const periodLabel = data
    ? data.periodStart === data.periodEnd
      ? `${data.periodStart} (${format(currentDate, 'EEEE', { locale: zhCN })})`
      : `${data.periodStart} ~ ${data.periodEnd}`
    : '';

  return (
    <Card className="rounded-lg shadow-2xs">
      <CardHeader className="flex flex-row items-center justify-between p-4 pb-2.5 gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <CardTitle className="text-base font-bold tracking-tight text-foreground">
            运营组数据
          </CardTitle>
          {/* 日 / 周 / 月 3 维度切换 */}
          <SegmentedControl<OperatorGroupDimension>
            ariaLabel="统计时间维度"
            value={dimension}
            onChange={setDimension}
            options={[
              { value: 'day', label: '日维度' },
              { value: 'week', label: '周维度' },
              { value: 'month', label: '月维度' },
            ]}
          />
        </div>

        {/* 时间前后选择器与日期弹窗 */}
        <div className="flex items-center gap-1.5">
          <HintTooltip
            content={
              dimension === 'day'
                ? '前一天'
                : dimension === 'week'
                  ? '上一周'
                  : '上一月'
            }
          >
            <Button
              variant="outline"
              size="icon"
              className="size-7 rounded-md"
              onClick={handlePrev}
              aria-label={
                dimension === 'day'
                  ? '前一天'
                  : dimension === 'week'
                    ? '上一周'
                    : '上一月'
              }
            >
              <ChevronLeft className="size-3.5" />
            </Button>
          </HintTooltip>

          <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs font-sans tabular-nums font-medium rounded-md gap-1.5 hover:bg-muted/50"
              >
                <CalendarIcon className="size-3 text-muted-foreground" />
                <span>{periodLabel || '选择日期'}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="end">
              <Calendar
                mode="single"
                selected={currentDate}
                onSelect={(d) => {
                  if (d) {
                    setCurrentDate(d);
                    setCalendarOpen(false);
                  }
                }}
                locale={zhCN}
                autoFocus
              />
            </PopoverContent>
          </Popover>

          <HintTooltip
            content={
              dimension === 'day'
                ? '后一天'
                : dimension === 'week'
                  ? '下一周'
                  : '下一月'
            }
          >
            <Button
              variant="outline"
              size="icon"
              className="size-7 rounded-md"
              onClick={handleNext}
              aria-label={
                dimension === 'day'
                  ? '后一天'
                  : dimension === 'week'
                    ? '下一周'
                    : '下一月'
              }
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </HintTooltip>

          <HintTooltip content="回到当前周期">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md gap-1"
              onClick={handleResetToday}
            >
              <RotateCcw className="size-3" />
              <span className="hidden sm:inline">
                {dimension === 'day'
                  ? '今天'
                  : dimension === 'week'
                    ? '本周'
                    : '本月'}
              </span>
            </Button>
          </HintTooltip>
        </div>
      </CardHeader>

      <CardContent className="p-4 pt-1">
          <AsyncPanelShell
            isLoading={isLoading}
            isError={isError}
            onRetry={() => refetch()}
            isEmpty={!data || data.groups.length === 0}
            loadingVariant="table"
            loadingRows={3}
            emptyTitle="该时段暂无运营组预约与实播数据"
            emptyCompact
          >
            {data && data.groups.length > 0 && (
            <div className="space-y-3">
            {!data.warehouseAvailable && (
              <p className="text-xs text-tone-attention-600 bg-tone-attention-50 px-2.5 py-1 rounded border border-tone-attention-200">
                数仓组映射不可用，所有运营已归入「未匹配组」
              </p>
            )}
            {/* 2 列双小组并排 Grid 布局（图 2 需求） */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
              {data.groups.map((g: OperatorGroupStat) => (
                <GroupBlock key={g.groupName} group={g} />
              ))}
            </div>
          </div>
            )}
          </AsyncPanelShell>
      </CardContent>
    </Card>
  );
};

export default OperatorGroupSection;
