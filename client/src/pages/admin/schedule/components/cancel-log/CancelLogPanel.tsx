import React, { useState } from 'react';
import dayjs from 'dayjs';
import {
  Loader2,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/date-field';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { AsyncPanelShell } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import {
  FieldChip,
  type FieldChipFamily,
} from '@/components/business-ui/field-chip';
import { useCancelLogs } from '@/api/admin-panel-queries';
import { normalizeCancelReason } from '@shared/cancel-reason-labels';
import { isValidDateStr } from '@shared/booking-window';
import type {
  CancelLogDateBy,
  CancelLogDomainFilter,
  CancelLogItem,
} from '@shared/admin-schedule';

const PAGE_SIZE = 15;

const DOMAIN_META: Record<
  CancelLogItem['domain'],
  { label: string; family: FieldChipFamily }
> = {
  live: { label: '直播', family: 'confirmed' },
  makeup: { label: '妆造', family: 'type-trial' },
  debug: { label: '调试', family: 'neutral' },
};

/** 近 30 天默认区间（含今天） */
const defaultRange = (): { start: string; end: string } => ({
  start: dayjs().subtract(29, 'day').format('YYYY-MM-DD'),
  end: dayjs().format('YYYY-MM-DD'),
});

/** 快捷范围（#14）：一键填入常用查询区间 */
const QUICK_RANGES: Array<{
  label: string;
  range: () => { start: string; end: string };
}> = [
  {
    label: '今天',
    range: () => ({
      start: dayjs().format('YYYY-MM-DD'),
      end: dayjs().format('YYYY-MM-DD'),
    }),
  },
  {
    label: '昨天',
    range: () => ({
      start: dayjs().subtract(1, 'day').format('YYYY-MM-DD'),
      end: dayjs().subtract(1, 'day').format('YYYY-MM-DD'),
    }),
  },
  {
    label: '近 7 天',
    range: () => ({
      start: dayjs().subtract(6, 'day').format('YYYY-MM-DD'),
      end: dayjs().format('YYYY-MM-DD'),
    }),
  },
  { label: '近 30 天', range: defaultRange },
];

const COLUMNS: DataTableColumn<CancelLogItem>[] = [
  {
    key: 'domain',
    header: '业务域',
    cell: (item) => {
      const meta = DOMAIN_META[item.domain] ?? {
        label: item.domain,
        family: 'neutral' as const,
      };
      return (
        <FieldChip family={meta.family} className="text-xs font-medium">
          {meta.label}
        </FieldChip>
      );
    },
  },
  {
    key: 'schedule',
    header: '排班日期与时段',
    cell: (item) => (
      <div className="space-y-0.5 whitespace-nowrap">
        <div className="font-sans text-xs font-semibold tabular-nums text-foreground">
          {item.date}
        </div>
        <div className="font-sans text-xs tabular-nums text-muted-foreground">{item.slot}</div>
      </div>
    ),
  },
  {
    key: 'roomName',
    header: '房间 / 调试师',
    cell: (item) => (
      <span className="text-xs font-semibold text-foreground whitespace-nowrap">
        {item.roomName || '—'}
      </span>
    ),
  },
  {
    key: 'streamerNickname',
    header: '主播',
    cell: (item) => (
      <span className="text-xs font-semibold text-foreground">
        {item.streamerNickname}
      </span>
    ),
  },
  {
    key: 'operator',
    header: '运营 / 发起人',
    cell: (item) => (
      <div className="text-xs text-muted-foreground space-y-0.5">
        <div>运营：{item.operatorName ?? '—'}</div>
        {item.bookedBy ? <div>发起：{item.bookedBy}</div> : null}
      </div>
    ),
  },
  {
    key: 'cancelReason',
    header: '取消原因',
    cell: (item) => (
      <span
        className="block max-w-xs truncate text-xs text-muted-foreground"
        title={item.cancelReason ?? undefined}
      >
        {item.cancelReason ? normalizeCancelReason(item.cancelReason) : '—'}
      </span>
    ),
  },
  {
    key: 'recordedAt',
    header: '取消时间',
    align: 'right',
    cell: (item) => (
      <span className="font-sans text-xs tabular-nums text-muted-foreground whitespace-nowrap">
        {item.recordedAt ? dayjs(item.recordedAt).format('MM-DD HH:mm') : '—'}
      </span>
    ),
  },
];

/**
 * 取消记录面板（直播 / 妆造 / 调试三域取消流水，React Query + DataTable）
 */
const CancelLogPanel: React.FC = () => {
  const initial = defaultRange();
  const [startInput, setStartInput] = useState(initial.start);
  const [endInput, setEndInput] = useState(initial.end);
  const [appliedStart, setAppliedStart] = useState(initial.start);
  const [appliedEnd, setAppliedEnd] = useState(initial.end);
  const [domain, setDomain] = useState<CancelLogDomainFilter>('all');
  const [dateBy, setDateBy] = useState<CancelLogDateBy>('cancelledAt');
  const [page, setPage] = useState(1);

  const query = useCancelLogs({
    startDate: appliedStart,
    endDate: appliedEnd,
    page,
    pageSize: PAGE_SIZE,
    domain,
    dateBy,
  });

  const data = query.data;
  const items = data?.items ?? [];

  const handleSearch = () => {
    if (!isValidDateStr(startInput) || !isValidDateStr(endInput)) {
      toast.error('日期格式应为 YYYY-MM-DD');
      return;
    }
    if (startInput > endInput) {
      toast.error('开始日期不能晚于结束日期');
      return;
    }
    setAppliedStart(startInput);
    setAppliedEnd(endInput);
    setPage(1);
  };

  const totalPages = data?.total
    ? Math.max(1, Math.ceil(data.total / PAGE_SIZE))
    : 1;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        覆盖直播、妆造与调试三域预约取消流水（含取消原因）；默认按取消操作时间倒序展示近 30 天
      </p>

      <div className="flex flex-col gap-2.5 pb-2 border-b border-border/40">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <BookingFilterBar<CancelLogDomainFilter>
            ariaLabel="取消记录业务域"
            value={domain}
            onChange={(next) => {
              setDomain(next);
              setPage(1);
            }}
            options={[
              { value: 'all', label: '全部' },
              { value: 'live', label: '直播' },
              { value: 'makeup', label: '妆造' },
              { value: 'debug', label: '调试' },
            ]}
          />
          <BookingFilterBar<CancelLogDateBy>
            ariaLabel="时间筛选口径"
            value={dateBy}
            onChange={(next) => {
              setDateBy(next);
              setPage(1);
            }}
            options={[
              { value: 'cancelledAt', label: '按取消时间' },
              { value: 'bookingDate', label: '按排班日期' },
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <DateField
            value={startInput}
            onChange={setStartInput}
            placeholder="开始日期"
            className="h-8 w-36 text-xs font-sans tabular-nums bg-background"
          />
          <span className="text-xs text-muted-foreground">至</span>
          <DateField
            value={endInput}
            onChange={setEndInput}
            placeholder="结束日期"
            className="h-8 w-36 text-xs font-sans tabular-nums bg-background"
          />
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_RANGES.map((q) => (
              <Button
                key={q.label}
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs px-2"
                onClick={() => {
                  const { start, end } = q.range();
                  setStartInput(start);
                  setEndInput(end);
                  setAppliedStart(start);
                  setAppliedEnd(end);
                  setPage(1);
                }}
              >
                {q.label}
              </Button>
            ))}
          </div>
          <Button
            variant="default"
            size="sm"
            className="h-8 text-xs px-3"
            onClick={handleSearch}
            disabled={query.isFetching}
          >
            {query.isFetching ? (
              <Loader2 className="size-3.5 animate-spin mr-1" />
            ) : (
              <Search className="size-3.5 mr-1" />
            )}
            查询
          </Button>
        </div>
      </div>

      <AsyncPanelShell
        isLoading={query.isLoading}
        isError={query.isError}
        onRetry={() => void query.refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={5}
        loadingColumns={7}
        emptyIcon={<CheckCircle2 className="size-4 text-tone-ok-600/80" />}
        emptyTitle="暂无取消记录"
        emptyDescription={`${appliedStart} ~ ${appliedEnd} 范围内没有符合条件的取消流水`}
      >
        <div className="space-y-3">
          <DataTable<CancelLogItem>
            columns={COLUMNS}
            data={items}
            rowKey={(item) => `${item.domain}-${item.id}`}
            className="rounded-md border border-border/80"
          />

          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">共 {data?.total ?? 0} 条</span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={query.isFetching || page <= 1}
                onClick={() => setPage(page - 1)}
                className="h-8 rounded-md text-xs"
              >
                <ChevronLeft className="size-3.5" />
                上一页
              </Button>
              <span className="tabular-nums">
                第 {page}/{totalPages} 页
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={query.isFetching || page >= totalPages}
                onClick={() => setPage(page + 1)}
                className="h-8 rounded-md text-xs"
              >
                下一页
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </AsyncPanelShell>
    </div>
  );
};

export default CancelLogPanel;
