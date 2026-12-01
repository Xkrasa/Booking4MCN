import dayjs from 'dayjs';
import { FieldChip, type FieldChipFamily } from '@/components/business-ui/field-chip';
import type { DataTableColumn } from '@/components/business-ui/data-table';
import { getCurrentWeekMonday } from '@shared/booking-window';
import type { Grade } from '@shared/api.interface';
import type { AttendanceCheckResponse } from '@shared/live-attendance';
import type { DailyStat, DashboardRanking } from '@shared/streamer-score';

export type AttendanceCheckRow = AttendanceCheckResponse['items'][number];
export type PeriodPresetKey = 'today' | 'this_week' | 'last_week' | 'this_month';

export interface PeriodPreset {
  value: PeriodPresetKey;
  label: string;
  startStr: string;
  endStr: string;
}

export const gradeBadgeFamily: Record<Grade, FieldChipFamily> = {
  S: 'confirmed',
  A: 'ok',
  B: 'attention',
  C: 'breach',
};

const attendanceVerdictFamily: Record<AttendanceCheckRow['verdict'], FieldChipFamily> = {
  on_time: 'ok',
  late: 'attention',
  no_show: 'breach',
  breach: 'breach',
};

const attendanceVerdictLabel: Record<AttendanceCheckRow['verdict'], string> = {
  on_time: '守约',
  late: '迟到/早退',
  no_show: '不来',
  breach: '违约',
};

export function toLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

export function buildPeriodPresets(todayStr: string): PeriodPreset[] {
  const today = dayjs(todayStr);
  const weekStart = dayjs(getCurrentWeekMonday());
  const weekEnd = weekStart.add(6, 'day');
  const lastWeekStart = weekStart.subtract(7, 'day');
  const lastWeekEnd = weekStart.subtract(1, 'day');
  return [
    { value: 'today', label: '今日', startStr: todayStr, endStr: todayStr },
    {
      value: 'this_week',
      label: '本周',
      startStr: weekStart.format('YYYY-MM-DD'),
      endStr: weekEnd.format('YYYY-MM-DD'),
    },
    {
      value: 'last_week',
      label: '上周',
      startStr: lastWeekStart.format('YYYY-MM-DD'),
      endStr: lastWeekEnd.format('YYYY-MM-DD'),
    },
    {
      value: 'this_month',
      label: '本月',
      startStr: today.startOf('month').format('YYYY-MM-DD'),
      endStr: today.endOf('month').format('YYYY-MM-DD'),
    },
  ];
}

export function buildRankingColumns(
  revenueMonthLabel: string,
): DataTableColumn<DashboardRanking>[] {
  const trimmedMonth = revenueMonthLabel.trim();
  return [
    {
      key: 'rank',
      header: '排名',
      className: 'w-14',
      cell: (item) => (
        <span
          className={
            item.rank <= 3
              ? 'font-bold tabular-nums text-foreground'
              : 'font-medium tabular-nums text-muted-foreground'
          }
        >
          {item.rank}
        </span>
      ),
    },
    {
      key: 'nickname',
      header: '主播',
      cell: (item) => (
        <div className="min-w-0">
          <div className="font-semibold text-sm text-foreground truncate">
            {item.nickname}
          </div>
          <div className="font-mono text-xs text-muted-foreground">
            {item.sphId}
          </div>
        </div>
      ),
    },
    {
      key: 'monthlyRevenue',
      header: trimmedMonth ? `${trimmedMonth}流水` : '月流水',
      align: 'right',
      cell: (item) => `¥${item.monthlyRevenue.toLocaleString()}`,
    },
    {
      key: 'compositeScore',
      header: '综合评分',
      align: 'right',
      cell: (item) => (
        <span className="font-semibold text-foreground">
          {item.compositeScore} 分
        </span>
      ),
    },
    {
      key: 'grade',
      header: '等级',
      align: 'right',
      cell: (item) => (
        <FieldChip
          family={gradeBadgeFamily[item.grade]}
          className="px-2 py-0.5 text-xs font-semibold"
        >
          {item.grade}
        </FieldChip>
      ),
    },
  ];
}

export const dailyStatsColumns: DataTableColumn<DailyStat>[] = [
  {
    key: 'date',
    header: '日期',
    className: 'font-sans tabular-nums text-xs text-muted-foreground',
  },
  {
    key: 'totalBookings',
    header: '预约场次',
    align: 'right',
    cell: (row: DailyStat) => `${row.totalBookings} 场`,
  },
  {
    key: 'activeStreamers',
    header: '活跃主播',
    align: 'right',
    cell: (row: DailyStat) => `${row.activeStreamers} 人`,
  },
];

export const attendanceColumns: DataTableColumn<AttendanceCheckRow>[] = [
  {
    key: 'nickname',
    header: '主播',
    cell: (row: AttendanceCheckRow) => (
      <span className="font-medium text-foreground truncate block max-w-[140px]">
        {row.nickname}
      </span>
    ),
  },
  {
    key: 'sphId',
    header: 'SphID',
    cell: (row: AttendanceCheckRow) => (
      <span className="font-mono text-xs text-muted-foreground truncate block max-w-[140px]">
        {row.sphId}
      </span>
    ),
  },
  {
    key: 'slot',
    header: '预约时段',
    className: 'font-sans tabular-nums text-xs text-muted-foreground whitespace-nowrap',
    cell: (row: AttendanceCheckRow) => `${row.startHour}:00-${row.endHour}:00`,
  },
  {
    key: 'bookedHours',
    header: '约播时长',
    align: 'right',
    cell: (row: AttendanceCheckRow) => `${row.bookedHours}h`,
  },
  {
    key: 'actualHours',
    header: '实播时长',
    align: 'right',
    cell: (row: AttendanceCheckRow) => `${row.actualHours}h`,
  },
  {
    key: 'verdict',
    header: '判定',
    align: 'right',
    cell: (row: AttendanceCheckRow) => (
      <FieldChip
        family={attendanceVerdictFamily[row.verdict]}
        className="text-xs font-semibold"
      >
        {attendanceVerdictLabel[row.verdict]}
      </FieldChip>
    ),
  },
];
