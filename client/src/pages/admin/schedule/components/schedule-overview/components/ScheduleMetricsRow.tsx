import type { FC } from 'react';
import { cn } from '@/lib/utils';
import type { PositiveMetricsDescription } from '@shared/schedule-board';

export interface ScheduleMetricsRowProps {
  metrics: PositiveMetricsDescription;
  className?: string;
}

/** 实播流水与实播时长展示条（排班网格卡片与紧凑看板共用） */
export const ScheduleMetricsRow: FC<ScheduleMetricsRowProps> = ({
  metrics,
  className,
}) => {
  if (!metrics.hasAny) return null;

  return (
    <div
      className={cn(
        'flex items-center gap-1.5 text-xs font-semibold tabular-nums',
        className,
      )}
    >
      {metrics.revenue !== null && (
        <span className="text-tone-metric-revenue">
          <span className="mr-0.5 font-normal opacity-80">实播</span>
          ¥{metrics.revenue.toLocaleString()}
        </span>
      )}
      {metrics.revenue !== null && metrics.duration !== null && (
        <span className="text-muted-foreground/40 font-normal">·</span>
      )}
      {metrics.duration !== null && (
        <span className="text-tone-metric-duration">
          {metrics.duration} 小时
        </span>
      )}
    </div>
  );
};
