import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { AlertTriangle, Download, Loader2, Play, Save } from 'lucide-react';
import { downloadCsv } from '@/lib/export-download';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  useLiveAttendanceList,
  useRunAttendanceCheck,
  useUpdateLiveAttendance,
} from '@/api/admin-panel-queries';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { getBeijingDateStr } from '@shared/booking-window';
import type {
  AttendanceVerdict,
  LiveAttendanceListItem,
} from '@shared/live-attendance';

type EditableVerdict = 'on_time' | 'late' | 'breach';

const VERDICT_META: Record<
  AttendanceVerdict,
  { label: string; family: FieldChipFamily }
> = {
  on_time: { label: '守约', family: 'ok' },
  late: { label: '迟到/早退', family: 'attention' },
  breach: { label: '违约', family: 'breach' },
  no_show: { label: '违约', family: 'breach' },
};

function toEditableVerdict(v: AttendanceVerdict | null): EditableVerdict | '' {
  if (!v) return '';
  return v === 'no_show' ? 'breach' : v;
}

function formatSlot(startHour: number, endHour: number): string {
  const s = String(startHour).padStart(2, '0');
  const e = endHour === 24 ? '24' : String(endHour).padStart(2, '0');
  return `${s}:00-${e}:00`;
}

/**
 * 直播考勤管理面板（管理员）：
 * - 先选日期，再触发「执行自动判定」（按数仓实播时长 vs 预约时长）；
 * - 持久化展示所选日期全部已确认直播预约及当前考勤判定；
 * - 支持行内人工改判（守约 / 迟到 / 违约）与标注人工原因。
 */
const LiveAttendancePanel: React.FC = () => {
  const todayStr = getBeijingDateStr();
  const yesterdayStr = dayjs(todayStr).subtract(1, 'day').format('YYYY-MM-DD');

  const [date, setDate] = useState<string>(yesterdayStr);
  const [verdictDrafts, setVerdictDrafts] = useState<Record<string, EditableVerdict | ''>>({});
  const [reasonDrafts, setReasonDrafts] = useState<Record<string, string>>({});
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(() => new Set());
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());

  const listQuery = useLiveAttendanceList(date);
  const checkMutation = useRunAttendanceCheck();
  const updateMutation = useUpdateLiveAttendance();

  const items: LiveAttendanceListItem[] = listQuery.data?.items ?? [];

  const handleDateChange = (nextDate: string) => {
    setDate(nextDate);
    setDirtyIds(new Set());
    setVerdictDrafts({});
    setReasonDrafts({});
    checkMutation.reset();
  };

  useEffect(() => {
    const serverItems = listQuery.data?.items;
    if (!serverItems) return;
    setVerdictDrafts((prev) => {
      const next = { ...prev };
      for (const it of serverItems) {
        if (!dirtyIds.has(it.bookingId)) {
          next[it.bookingId] = toEditableVerdict(it.verdict);
        }
      }
      return next;
    });
    setReasonDrafts((prev) => {
      const next = { ...prev };
      for (const it of serverItems) {
        if (!dirtyIds.has(it.bookingId)) {
          next[it.bookingId] = it.reason ?? '';
        }
      }
      return next;
    });
  }, [listQuery.data, dirtyIds]);

  const handleRunCheck = async () => {
    try {
      const res = await checkMutation.mutateAsync(date);
      if (res.skippedReason === 'data_not_ready') {
        toast.warning(`${res.date} 数仓实播数据尚未就绪，本次判定已跳过`);
      } else if (res.skippedReason === 'next_day_data_not_ready') {
        toast.warning(`${res.date} 存在跨午夜场次，次日数仓数据尚未就绪，本次判定已跳过`);
      } else {
        toast.success(
          `${res.date} 判定完成：共 ${res.total} 场（新增 ${res.updated} 场）`,
        );
      }
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '自动判定失败，请重试'));
    }
  };

  const handleSaveRow = async (item: LiveAttendanceListItem) => {
    if (savingIds.has(item.bookingId)) return;
    const targetVerdict = verdictDrafts[item.bookingId];
    const targetReason = (reasonDrafts[item.bookingId] ?? '').trim();
    if (!targetVerdict) {
      toast.error('请先选择考勤判定结果');
      return;
    }

    setSavingIds((prev) => new Set(prev).add(item.bookingId));
    try {
      const res = await updateMutation.mutateAsync({
        bookingId: item.bookingId,
        payload: {
          verdict: targetVerdict,
          reason: targetReason,
        },
      });
      setDirtyIds((prev) => {
        const next = new Set(prev);
        next.delete(item.bookingId);
        return next;
      });
      notifyActionSuccess(res.message, '考勤已更新', {
        id: `live-attendance-${item.bookingId}`,
      });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '保存失败'));
    } finally {
      setSavingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.bookingId);
        return next;
      });
    }
  };

  const columns: DataTableColumn<LiveAttendanceListItem>[] = [
    {
      key: 'slot',
      header: '时段与直播间',
      cell: (it) => (
        <div className="space-y-0.5">
          <div className="font-sans text-xs font-semibold tabular-nums text-foreground">
            {formatSlot(it.startHour, it.endHour)}
          </div>
          <div className="text-xs text-muted-foreground">{it.roomName}</div>
        </div>
      ),
    },
    {
      key: 'streamer',
      header: '主播',
      cell: (it) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <span>{it.streamerNickname}</span>
            {it.bookingType === 'trial' ? (
              <FieldChip family="type-trial" className="py-px text-xs font-medium">
                试播
              </FieldChip>
            ) : null}
            {it.waived ? (
              <FieldChip family="neutral" className="py-px text-xs font-medium">
                已豁免
              </FieldChip>
            ) : null}
          </div>
          {it.streamerSphId ? (
            <div className="font-mono text-xs text-muted-foreground">{it.streamerSphId}</div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'operatorName',
      header: '运营',
      cell: (it) => (
        <span className="text-xs text-muted-foreground">{it.operatorName || '—'}</span>
      ),
    },
    {
      key: 'currentVerdict',
      header: '当前判定',
      cell: (it) => {
        const meta = it.verdict ? VERDICT_META[it.verdict] : null;
        return meta ? (
          <FieldChip family={meta.family} className="text-xs font-semibold">
            {meta.label}
          </FieldChip>
        ) : (
          <span className="text-xs text-muted-foreground">待判定</span>
        );
      },
    },
    {
      key: 'editVerdict',
      header: '修订判定',
      cell: (it) => {
        const value = verdictDrafts[it.bookingId] ?? toEditableVerdict(it.verdict);
        return (
          <Select
            value={value || undefined}
            onValueChange={(next) => {
              setVerdictDrafts((prev) => ({
                ...prev,
                [it.bookingId]: next as EditableVerdict,
              }));
              setDirtyIds((prev) => new Set(prev).add(it.bookingId));
            }}
          >
            <SelectTrigger className="h-8 w-28 text-xs">
              <SelectValue placeholder="选择判定" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="on_time" className="text-xs">
                守约
              </SelectItem>
              <SelectItem value="late" className="text-xs">
                迟到/早退
              </SelectItem>
              <SelectItem value="breach" className="text-xs">
                违约
              </SelectItem>
            </SelectContent>
          </Select>
        );
      },
    },
    {
      key: 'reason',
      header: '人工原因（选填）',
      cell: (it) => (
        <Input
          value={reasonDrafts[it.bookingId] ?? it.reason ?? ''}
          onChange={(e) => {
            setReasonDrafts((prev) => ({
              ...prev,
              [it.bookingId]: e.target.value,
            }));
            setDirtyIds((prev) => new Set(prev).add(it.bookingId));
          }}
          placeholder="如：临时调班 / 设备故障"
          className="h-8 w-44 text-xs rounded-md"
        />
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (it) => {
        const saving = savingIds.has(it.bookingId);
        const dirty = dirtyIds.has(it.bookingId);
        return (
          <Button
            type="button"
            size="sm"
            variant={dirty ? 'default' : 'outline'}
            className="h-8 rounded-md text-xs font-medium px-2.5"
            disabled={saving}
            onClick={() => void handleSaveRow(it)}
          >
            {saving ? (
              <Loader2 className="size-3.5 animate-spin mr-1" />
            ) : (
              <Save className="size-3.5 mr-1" />
            )}
            保存
          </Button>
        );
      },
    },
  ];

  const checkResult = checkMutation.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <DateField
            value={date}
            onChange={handleDateChange}
            placeholder="选择考勤日期"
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

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs px-2.5 gap-1.5"
            disabled={items.length === 0}
            onClick={() =>
              downloadCsv(
                `live-attendance-${date}.csv`,
                ['日期', '直播间', '时段', '主播', '主播编码', '运营', '当前判定', '人工原因', '是否豁免'],
                items.map((it) => [
                  date,
                  it.roomName,
                  formatSlot(it.startHour, it.endHour),
                  it.streamerNickname,
                  it.streamerSphId ?? '',
                  it.operatorName ?? '',
                  it.verdict ? VERDICT_META[it.verdict].label : '待判定',
                  it.reason ?? '',
                  it.waived ? '是' : '否',
                ]),
              )
            }
          >
            <Download className="size-3.5" />
            导出 CSV
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 text-xs px-3 gap-1.5"
            disabled={checkMutation.isPending}
            onClick={() => void handleRunCheck()}
          >
            {checkMutation.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Play className="size-3.5" />
            )}
            执行自动判定（{date}）
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        自动判定按数仓实播时长对比预约时长：实播 ≥ 80% 记守约，0 &lt; 实播 &lt; 80% 记迟到/早退，无实播记违约；重复执行自动跳过已判定场次。
      </p>

      {checkResult && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
          {checkResult.skippedReason ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-tone-attention-800">
              <AlertTriangle className="size-3.5 shrink-0" />
              {checkResult.skippedReason === 'next_day_data_not_ready'
                ? `${checkResult.date} 存在跨午夜场次，次日数仓数据尚未就绪，本次判定已跳过（未写入任何结果）`
                : `${checkResult.date} 数仓实播数据尚未就绪，本次判定已跳过（未写入任何结果）`}
            </span>
          ) : (
            <>
              <span className="font-semibold text-foreground">
                {checkResult.date} 判定结果：
              </span>
              <span className="text-muted-foreground tabular-nums">共 {checkResult.total} 场</span>
              <span className="font-medium text-tone-ok-700 tabular-nums">
                守约 {checkResult.onTime}
              </span>
              <span className="font-medium text-tone-attention-700 tabular-nums">
                迟到/早退 {checkResult.late}
              </span>
              <span className="font-medium text-tone-breach-700 tabular-nums">
                违约 {(checkResult.breach ?? 0) + (checkResult.noShow ?? 0)}
              </span>
              <span className="text-muted-foreground">
                {checkResult.updated > 0
                  ? `本次新增判定 ${checkResult.updated} 场`
                  : '该日此前已全部判定（未重复累加）'}
              </span>
            </>
          )}
        </div>
      )}

      <AsyncPanelShell
        isLoading={listQuery.isLoading}
        isError={listQuery.isError}
        onRetry={() => void listQuery.refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={4}
        loadingColumns={6}
        emptyTitle="该日期暂无已确认的主播直播预约"
      >
        <DataTable<LiveAttendanceListItem>
          columns={columns}
          data={items}
          rowKey={(it) => it.bookingId}
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>
    </div>
  );
};

export default LiveAttendancePanel;
