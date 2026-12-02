import React, { useState, useEffect } from 'react';
import { Loader2, Save, Clock, AlertTriangle, Download } from 'lucide-react';
import { downloadCsv } from '@/lib/export-download';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import dayjs from 'dayjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateField } from '@/components/date-field';
import { AsyncPanelShell } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import {
  FieldChip,
  type FieldChipFamily,
} from '@/components/business-ui/field-chip';
import {
  useMakeupAttendance,
  useRecordMakeupAttendance,
} from '@/api/admin-panel-queries';
import { getBeijingDateStr } from '@shared/booking-window';
import type { MakeupAttendanceItem } from '@shared/makeup-booking';

const VERDICT_META: Record<string, { label: string; family: FieldChipFamily }> = {
  normal: { label: '正常履约', family: 'ok' },
  late: { label: '迟到（≤15分钟）', family: 'attention' },
  breach: { label: '违约（>15分钟）', family: 'breach' },
};

const MakeupAttendance: React.FC = () => {
  const todayStr = getBeijingDateStr();
  const yesterdayStr = dayjs(todayStr).subtract(1, 'day').format('YYYY-MM-DD');

  const [date, setDate] = useState(todayStr);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  /** 人工原因（#15，选填）：与到岗时间同形，录入时覆盖、刷新后回填 */
  const [reasons, setReasons] = useState<Record<string, string>>({});
  /** 仅回填非脏行，避免 refetch 覆盖管理员尚未保存的其他行草稿 */
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(() => new Set());
  const [timeErrors, setTimeErrors] = useState<Record<string, string>>({});

  const { data, isLoading, isError, refetch } = useMakeupAttendance(date);
  const recordMutation = useRecordMakeupAttendance();
  const items: MakeupAttendanceItem[] = data ?? [];
  const [submittingIds, setSubmittingIds] = useState<Set<string>>(new Set());

  const handleDateChange = (nextDate: string) => {
    setDate(nextDate);
    setDirtyIds(new Set());
    setInputs({});
    setReasons({});
    setTimeErrors({});
  };

  useEffect(() => {
    if (!data) return;
    setInputs((prev) => {
      const next = { ...prev };
      for (const it of data) {
        if (!dirtyIds.has(it.bookingId)) {
          next[it.bookingId] = it.recorded && it.actualArriveTime ? it.actualArriveTime : '';
        }
      }
      return next;
    });
    setReasons((prev) => {
      const next = { ...prev };
      for (const it of data) {
        if (!dirtyIds.has(it.bookingId)) {
          next[it.bookingId] = it.reason ?? '';
        }
      }
      return next;
    });
  }, [data, dirtyIds]);

  const handleRecord = async (item: MakeupAttendanceItem) => {
    if (submittingIds.has(item.bookingId)) return;
    const arriveTime = (inputs[item.bookingId] ?? '').trim();
    if (!/^\d{1,2}:\d{2}$/.test(arriveTime)) {
      setTimeErrors((prev) => ({
        ...prev,
        [item.bookingId]: '请输入到岗时间（HH:mm）',
      }));
      return;
    }
    setTimeErrors((prev) => {
      if (!prev[item.bookingId]) return prev;
      const next = { ...prev };
      delete next[item.bookingId];
      return next;
    });
    setSubmittingIds((prev) => new Set(prev).add(item.bookingId));
    try {
      const res = await recordMutation.mutateAsync({
        bookingId: item.bookingId,
        arriveTime,
        reason: (reasons[item.bookingId] ?? '').trim(),
      });
      setDirtyIds((prev) => {
        const next = new Set(prev);
        next.delete(item.bookingId);
        return next;
      });
      notifyActionSuccess(res.message, '考勤已录入', {
        id: `makeup-attendance-${item.bookingId}`,
      });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '录入失败'));
    } finally {
      setSubmittingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.bookingId);
        return next;
      });
    }
  };

  const attendanceColumns: DataTableColumn<MakeupAttendanceItem>[] = [
    {
      key: 'slotName',
      header: '档位',
      cell: (it) => (
        <span className="font-bold text-foreground">
          {it.slotName}
          {it.waived ? (
            <FieldChip family="neutral" className="ml-1.5 py-px text-xs font-semibold">
              已豁免
            </FieldChip>
          ) : null}
        </span>
      ),
    },
    { key: 'artistName', header: '妆造师' },
    {
      key: 'associatedStreamer',
      header: '关联主播',
      cell: (it) => (
        <span className="text-muted-foreground">{it.associatedStreamer || '—'}</span>
      ),
    },
    {
      key: 'slotStartTime',
      header: '档位开始',
      className: 'text-center font-sans tabular-nums',
      headerClassName: 'text-center',
      cell: (it) => (
        <span className="inline-flex items-center gap-1">
          <Clock className="w-3 h-3 text-muted-foreground/70" />
          {it.slotStartTime}
        </span>
      ),
    },
    {
      key: 'arriveTime',
      header: '实际到岗时间',
      cell: (it) => (
        <div className="space-y-1">
          <Input
            type="time"
            step="60"
            value={inputs[it.bookingId] ?? ''}
            onChange={(e) => {
              setInputs((prev) => ({
                ...prev,
                [it.bookingId]: e.target.value,
              }));
              setDirtyIds((prev) => new Set(prev).add(it.bookingId));
              if (timeErrors[it.bookingId]) {
                setTimeErrors((prev) => {
                  const next = { ...prev };
                  delete next[it.bookingId];
                  return next;
                });
              }
            }}
            className="w-28 h-8 text-xs rounded-md font-sans tabular-nums"
            placeholder="HH:mm"
          />
          {timeErrors[it.bookingId] && (
            <p className="text-xs text-destructive">{timeErrors[it.bookingId]}</p>
          )}
        </div>
      ),
    },
    {
      key: 'reason',
      header: '原因（选填）',
      cell: (it) => (
        <Input
          value={reasons[it.bookingId] ?? ''}
          onChange={(e) => {
            setReasons((prev) => ({
              ...prev,
              [it.bookingId]: e.target.value,
            }));
            setDirtyIds((prev) => new Set(prev).add(it.bookingId));
          }}
          className="w-44 h-8 text-xs rounded-md"
          placeholder="如：堵车 / 补妆超时"
        />
      ),
    },
    {
      key: 'verdict',
      header: '判定结果',
      cell: (it) => {
        const verdict = it.verdict ? VERDICT_META[it.verdict] : undefined;
        return verdict ? (
          <FieldChip family={verdict.family} className="text-xs font-semibold">
            {verdict.label}
          </FieldChip>
        ) : (
          <span className="text-xs text-muted-foreground">未录入</span>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (it) => {
        const dirty = dirtyIds.has(it.bookingId);
        return (
          <Button
            size="sm"
            variant={dirty ? 'default' : 'outline'}
            className="h-8 rounded-md text-xs font-medium px-2.5"
            disabled={submittingIds.has(it.bookingId)}
            onClick={() => void handleRecord(it)}
          >
            {submittingIds.has(it.bookingId) ? (
              <Loader2 className="size-3.5 animate-spin mr-1" />
            ) : (
              <Save className="size-3.5 mr-1" />
            )}
            {it.recorded ? '更新' : '录入'}
          </Button>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <DateField
            value={date}
            onChange={handleDateChange}
            placeholder="选择日期"
            className="h-8 w-36 text-xs font-sans tabular-nums"
          />
          <Button
            type="button"
            variant={date === yesterdayStr ? 'default' : 'outline'}
            size="sm"
            className="h-8 text-xs px-2.5"
            onClick={() => handleDateChange(yesterdayStr)}
          >
            昨天
          </Button>
          <Button
            type="button"
            variant={date === todayStr ? 'default' : 'outline'}
            size="sm"
            className="h-8 text-xs px-2.5"
            onClick={() => handleDateChange(todayStr)}
          >
            今天
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 text-xs px-2.5 gap-1.5"
          disabled={items.length === 0}
          onClick={() =>
            downloadCsv(
              `makeup-attendance-${date}.csv`,
              ['日期', '档位', '档位开始', '妆造师', '主播', '到岗时间', '判定', '人工原因', '是否豁免'],
              items.map((it) => [
                date,
                it.slotName,
                it.slotStartTime,
                it.artistName,
                it.associatedStreamer ?? '',
                it.actualArriveTime ?? '',
                it.verdict ? (VERDICT_META[it.verdict]?.label ?? it.verdict) : '未录入',
                it.reason ?? '',
                it.waived ? '是' : '否',
              ]),
            )
          }
        >
          <Download className="size-3.5" />
          导出 CSV
        </Button>
      </div>

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <AlertTriangle className="size-3.5 text-tone-attention-500 shrink-0" />
        <span>
          到岗 ≤ 档位开始记正常履约；晚于开始且 ≤ 15 分钟记迟到；超过 15 分钟记违约。原因（选填）用于标注迟到/违约的具体事由
        </span>
      </div>

      <AsyncPanelShell
        isLoading={isLoading}
        isError={isError}
        onRetry={() => refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={4}
        loadingColumns={5}
        emptyTitle="该日期暂无已确认的妆造预约"
      >
        <DataTable<MakeupAttendanceItem>
          columns={attendanceColumns}
          data={items}
          rowKey={(it) => it.bookingId}
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>
    </div>
  );
};

export default MakeupAttendance;
