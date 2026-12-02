import { useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { downloadCsv } from '@/lib/export-download';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Image } from '@client/src/components/ui/image';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { LoadingState, EmptyState, ErrorState } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import {
  FieldChip,
  type FieldChipFamily,
} from '@/components/business-ui/field-chip';
import {
  useMakeupStreamerLedger,
  useStreamerLedger,
  useWaiveLiveAttendance,
  useWaiveMakeupAttendance,
} from '@/api/admin-panel-queries';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import WaiveViolationDialog, {
  type WaiveViolationTarget,
} from './WaiveViolationDialog';
import type {
  MonthlyBanSummary,
  StreamerLedgerRecord,
} from '@shared/live-attendance';
import type { MakeupStreamerLedgerRecord } from '@shared/makeup-booking';

const VERDICT_LABELS: Record<string, string> = {
  breach: '违约',
  no_show: '违约',
  absent: '违约',
  late: '迟到',
};

/** 时段展示：`20:00-24:00`（endHour 24 表示当天 24 点收播） */
const formatSlot = (r: Pick<StreamerLedgerRecord, 'startHour' | 'endHour'>): string =>
  `${String(r.startHour).padStart(2, '0')}:00-${r.endHour === 24 ? '24' : String(r.endHour).padStart(2, '0')}:00`;

/** 月份状态标签（生效中 / 已到期 / 已整人解封 / 未达阈值）→ FieldChip 家族 */
function monthStatus(m: MonthlyBanSummary): { label: string; family: FieldChipFamily } {
  if (m.active) {
    return { label: `生效中 · 封禁 ${m.banDays} 天`, family: 'breach' };
  }
  if (m.exempted) {
    return { label: '已整人解封（该月该档不再生效）', family: 'attention' };
  }
  return { label: m.banDays === null ? '未达阈值' : '已到期', family: 'neutral' };
}

/** 按月折算表的列定义（数字列右对齐等宽，规格归 DataTable） */
const MONTH_COLUMNS: DataTableColumn<MonthlyBanSummary>[] = [
  {
    key: 'month',
    header: '月份',
    cell: (m) => (
      <span className="font-sans text-xs font-bold tabular-nums text-foreground">
        {m.month}
      </span>
    ),
  },
  {
    key: 'counts',
    header: '违约 / 迟到',
    align: 'right',
    cell: (m) => (
      <span className="font-bold">
        {m.breachCount} / {m.lateCount}
      </span>
    ),
  },
  {
    key: 'banScore',
    header: '折算分',
    align: 'right',
    cell: (m) => <span className="font-bold">{m.banScore}</span>,
  },
  {
    key: 'banDays',
    header: '档位',
    cell: (m) => (m.banDays === null ? '—' : `封禁 ${m.banDays} 天`),
  },
  {
    key: 'range',
    header: '起算 → 到期',
    align: 'right',
    cell: (m) => (
      <span className="text-muted-foreground">
        {m.triggerDate ?? '—'} → {m.unbanDate ?? '—'}
      </span>
    ),
  },
  {
    key: 'status',
    header: '状态',
    cell: (m) => {
      const st = monthStatus(m);
      return (
        <FieldChip family={st.family} className="text-xs font-semibold">
          {st.label}
        </FieldChip>
      );
    },
  },
];

type LedgerDomainTab = 'live' | 'makeup';

/**
 * 主播履约台账（直播 + 妆造双域）：
 * 按主播维度列出全部违约与迟到场次（含已豁免，记录永久保留）与当前封禁状态，
 * 不依赖封禁是否仍在生效，支持双域逐场豁免。
 */
const StreamerLedgerPanel: React.FC = () => {
  const [input, setInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [domainTab, setDomainTab] = useState<LedgerDomainTab>('live');

  const liveLedger = useStreamerLedger(keyword);
  const makeupLedger = useMakeupStreamerLedger(keyword);
  const waiveLive = useWaiveLiveAttendance();
  const waiveMakeup = useWaiveMakeupAttendance();
  const [waiveTarget, setWaiveTarget] = useState<WaiveViolationTarget | null>(null);

  const liveData = liveLedger.data;
  const makeupData = makeupLedger.data;
  const isLoading = liveLedger.isLoading || makeupLedger.isLoading;
  const isError = liveLedger.isError && makeupLedger.isError;
  const anyFound = Boolean(liveData?.found || makeupData?.found);

  const liveRecordColumns: DataTableColumn<StreamerLedgerRecord>[] = [
    {
      key: 'bookingDate',
      header: '日期',
      cell: (r) => (
        <span className="font-sans text-xs tabular-nums text-foreground">
          {r.bookingDate}
          {r.isTrigger && (
            <FieldChip family="breach" className="ml-1.5 py-px text-xs font-semibold">
              触发
            </FieldChip>
          )}
        </span>
      ),
    },
    {
      key: 'slot',
      header: '时段',
      cell: (r) => (
        <span className="font-sans tabular-nums text-foreground">{formatSlot(r)}</span>
      ),
    },
    {
      key: 'verdict',
      header: '判定',
      cell: (r) => (
        <FieldChip
          family={r.verdict === 'late' ? 'attention' : 'breach'}
          className="text-xs font-semibold"
        >
          {VERDICT_LABELS[r.verdict] ?? r.verdict}
        </FieldChip>
      ),
    },
    {
      key: 'reason',
      header: '人工原因',
      cell: (r) => <span className="text-muted-foreground">{r.reason || '—'}</span>,
    },
    {
      key: 'waived',
      header: '豁免',
      cell: (r) =>
        r.waived ? (
          <span className="space-y-1">
            <span className="block text-tone-attention-900">
              <FieldChip family="neutral" className="mr-1.5 py-px text-xs font-semibold">
                已豁免
              </FieldChip>
              {r.waiveReason || '（未填原因）'}
              {r.waivedBy ? ` · ${r.waivedBy}` : ''}
            </span>
            {r.waiveImageUrl && (
              <Image
                src={r.waiveImageUrl}
                alt="豁免凭证"
                className="max-h-20 rounded-md border border-border object-contain"
              />
            )}
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (r) =>
        !r.waived ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() =>
              setWaiveTarget({
                domain: 'live',
                items: [
                  {
                    bookingId: r.bookingId,
                    label: `${r.bookingDate} ${formatSlot(r)} · ${
                      VERDICT_LABELS[r.verdict] ?? r.verdict
                    }`,
                  },
                ],
              })
            }
          >
            豁免
          </Button>
        ) : null,
    },
  ];

  const makeupRecordColumns: DataTableColumn<MakeupStreamerLedgerRecord>[] = [
    {
      key: 'bookingDate',
      header: '日期',
      cell: (r) => (
        <span className="font-sans text-xs tabular-nums text-foreground">
          {r.bookingDate}
        </span>
      ),
    },
    {
      key: 'slotName',
      header: '档位',
      cell: (r) => <span className="text-foreground">{r.slotName}</span>,
    },
    {
      key: 'artistName',
      header: '妆造师',
      cell: (r) => <span className="text-muted-foreground">{r.artistName}</span>,
    },
    {
      key: 'verdict',
      header: '判定',
      cell: (r) => (
        <FieldChip
          family={r.verdict === 'late' ? 'attention' : 'breach'}
          className="text-xs font-semibold"
        >
          {VERDICT_LABELS[r.verdict] ?? r.verdict}
        </FieldChip>
      ),
    },
    {
      key: 'reason',
      header: '人工原因',
      cell: (r) => <span className="text-muted-foreground">{r.reason || '—'}</span>,
    },
    {
      key: 'waived',
      header: '豁免',
      cell: (r) =>
        r.waived ? (
          <span className="space-y-1">
            <span className="block text-tone-attention-900">
              <FieldChip family="neutral" className="mr-1.5 py-px text-xs font-semibold">
                已豁免
              </FieldChip>
              {r.waiveReason || '（未填原因）'}
              {r.waivedBy ? ` · ${r.waivedBy}` : ''}
            </span>
            {r.waiveImageUrl && (
              <Image
                src={r.waiveImageUrl}
                alt="豁免凭证"
                className="max-h-20 rounded-md border border-border object-contain"
              />
            )}
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (r) =>
        !r.waived ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() =>
              setWaiveTarget({
                domain: 'makeup',
                items: [
                  {
                    bookingId: r.bookingId,
                    label: `${r.bookingDate} ${r.slotName} · ${
                      VERDICT_LABELS[r.verdict] ?? r.verdict
                    }`,
                  },
                ],
              })
            }
          >
            豁免
          </Button>
        ) : null,
    },
  ];

  const displayNickname = liveData?.nickname || makeupData?.nickname || '（无昵称）';
  const displaySphId = liveData?.sphId || makeupData?.sphId || '';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setKeyword(input.trim());
          }}
          placeholder="输入主播昵称或 SphID"
          className="max-w-xs h-8 text-xs"
        />
        <Button
          size="sm"
          className="h-8 text-xs"
          disabled={!input.trim()}
          onClick={() => setKeyword(input.trim())}
        >
          查询
        </Button>
        <span className="text-xs text-muted-foreground">
          同步查询主播的直播与妆造违约/迟到记录（含已豁免），封禁到期后仍可查、仍可豁免
        </span>
      </div>

      {!keyword && (
        <EmptyState
          compact
          title="输入主播后点击查询"
          description="台账覆盖直播与妆造双域，不依赖封禁状态，历史场次永久可查"
        />
      )}

      {keyword && isLoading && <LoadingState variant="list" rows={3} />}
      {keyword && isError && (
        <ErrorState
          onRetry={() => {
            void liveLedger.refetch();
            void makeupLedger.refetch();
          }}
        />
      )}

      {keyword && !isLoading && !isError && !anyFound && (
        <EmptyState
          compact
          title="未找到该主播的履约记录"
          description="核对昵称或 SphID 是否正确；也可能这位主播确实没有直播/妆造违约记录"
        />
      )}

      {keyword && !isLoading && anyFound && (
        <div className="space-y-4">
          {/* 双域概要条（留白 + 细边框，不嵌套多层卡片） */}
          <div className="space-y-2 rounded-md border border-border/80 bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-foreground">{displayNickname}</span>
              {displaySphId && (
                <span className="font-mono text-xs text-muted-foreground">
                  {displaySphId}
                </span>
              )}
              <Badge
                variant={liveData?.banned || makeupData?.banned ? 'destructive' : 'secondary'}
                className="rounded text-xs"
              >
                {liveData?.banned || makeupData?.banned ? '当前封禁中' : '未封禁'}
              </Badge>
            </div>
            {liveData?.banned && liveData.bannedLabel && (
              <p className="text-xs text-tone-breach-800">直播：{liveData.bannedLabel}</p>
            )}
            {makeupData?.banned && makeupData.bannedLabel && (
              <p className="text-xs text-tone-breach-800">妆造：{makeupData.bannedLabel}</p>
            )}
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              <span>
                直播未豁免：违约{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {liveData?.totalBreach ?? 0}
                </span>{' '}
                · 迟到{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {liveData?.totalLate ?? 0}
                </span>{' '}
                · 本月折算{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {liveData?.currentMonthScore ?? 0}
                </span>{' '}
                分
              </span>
              <span>
                妆造未豁免：违约{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {makeupData?.totalBreach ?? 0}
                </span>{' '}
                · 迟到{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {makeupData?.totalLate ?? 0}
                </span>{' '}
                · 全历史折算{' '}
                <span className="font-sans tabular-nums font-bold text-foreground">
                  {makeupData?.banScore ?? 0}
                </span>{' '}
                分（≥4 封禁）
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <BookingFilterBar<LedgerDomainTab>
              ariaLabel="台账业务域"
              value={domainTab}
              onChange={setDomainTab}
              options={[
                {
                  value: 'live',
                  label: `直播履约（${liveData?.records.length ?? 0}）`,
                },
                {
                  value: 'makeup',
                  label: `妆造履约（${makeupData?.records.length ?? 0}）`,
                },
              ]}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs px-2.5 gap-1.5"
              disabled={
                domainTab === 'live'
                  ? (liveData?.records.length ?? 0) === 0
                  : (makeupData?.records.length ?? 0) === 0
              }
              onClick={() => {
                if (domainTab === 'live') {
                  const records = liveData?.records ?? [];
                  downloadCsv(
                    `streamer-live-ledger-${displayNickname}.csv`,
                    ['主播', '日期', '时段', '判定', '原因', '是否豁免', '豁免原因'],
                    records.map((r) => [
                      displayNickname,
                      r.bookingDate,
                      formatSlot(r),
                      VERDICT_LABELS[r.verdict] ?? r.verdict,
                      r.reason ?? '',
                      r.waived ? '是' : '否',
                      r.waiveReason ?? '',
                    ]),
                  );
                } else {
                  const records = makeupData?.records ?? [];
                  downloadCsv(
                    `streamer-makeup-ledger-${displayNickname}.csv`,
                    ['主播', '日期', '档位', '妆造师', '判定', '人工原因', '是否豁免', '豁免原因'],
                    records.map((r) => [
                      displayNickname,
                      r.bookingDate,
                      r.slotName,
                      r.artistName,
                      VERDICT_LABELS[r.verdict] ?? r.verdict,
                      r.reason ?? '',
                      r.waived ? '是' : '否',
                      r.waiveReason ?? '',
                    ]),
                  );
                }
              }}
            >
              <Download className="size-3.5" />
              导出 CSV
            </Button>
          </div>

          {domainTab === 'live' ? (
            <div className="space-y-4">
              {liveData && liveData.months.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-muted-foreground">按月阶梯折算</h4>
                  <DataTable<MonthlyBanSummary>
                    columns={MONTH_COLUMNS}
                    data={liveData.months}
                    rowKey={(m) => m.month}
                    className="rounded-md border border-border/80"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold text-muted-foreground">直播违约 / 迟到场次</h4>
                <DataTable<StreamerLedgerRecord>
                  columns={liveRecordColumns}
                  data={liveData?.records ?? []}
                  rowKey={(r) => r.bookingId}
                  rowClassName={() => 'align-top'}
                  emptyTitle="该主播暂无直播违约或迟到记录"
                  className="rounded-md border border-border/80"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-muted-foreground">妆造违约 / 迟到场次</h4>
              <DataTable<MakeupStreamerLedgerRecord>
                columns={makeupRecordColumns}
                data={makeupData?.records ?? []}
                rowKey={(r) => r.bookingId}
                rowClassName={() => 'align-top'}
                emptyTitle="该主播暂无妆造违约或迟到记录"
                className="rounded-md border border-border/80"
              />
            </div>
          )}
        </div>
      )}

      <WaiveViolationDialog
        target={waiveTarget}
        pending={waiveLive.isPending || waiveMakeup.isPending}
        onClose={() => setWaiveTarget(null)}
        onSubmit={async (payload) => {
          if (!waiveTarget) return;
          try {
            const res =
              waiveTarget.domain === 'makeup'
                ? await waiveMakeup.mutateAsync(payload)
                : await waiveLive.mutateAsync(payload);
            notifyActionSuccess(res.message, '已豁免该场违约', { id: 'ledger-waive' });
            setWaiveTarget(null);
          } catch (error) {
            toast.error(extractApiErrorMessage(error, '豁免失败'));
          }
        }}
      />
    </div>
  );
};

export default StreamerLedgerPanel;
