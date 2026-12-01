import { FieldChip } from '@/components/business-ui/field-chip';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import { AsyncPanelShell } from '@/components/states';
import { useDebugFeedbackGaps } from '@/api/booking-queries';

type FeedbackGapRow = NonNullable<
  ReturnType<typeof useDebugFeedbackGaps>['data']
>['items'][number];

const COLUMNS: DataTableColumn<FeedbackGapRow>[] = [
  {
    key: 'slot',
    header: '日期与档位',
    cell: (item) => (
      <span className="font-sans text-xs font-semibold tabular-nums text-foreground whitespace-nowrap">
        {item.bookingDate} {item.slotName}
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
    key: 'technicianName',
    header: '调试师',
    cell: (item) => (
      <span className="text-xs text-muted-foreground">{item.technicianName}</span>
    ),
  },
  {
    key: 'operatorName',
    header: '挂起运营',
    align: 'right',
    className: 'font-sans',
    cell: (item) => (
      <FieldChip family="breach" className="text-xs font-semibold">
        运营 {item.operatorName}
      </FieldChip>
    ),
  },
];

/**
 * 反馈缺失：已调试但超 24 小时未上传反馈的档期。
 * 与运营侧的反馈挂起判定同源，便于解释「他为什么约不了」。
 */
const FeedbackGapsPanel: React.FC = () => {
  const gaps = useDebugFeedbackGaps();
  const items = gaps.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          已调试但超 24 小时未上传反馈；这些档期正让对应运营处于反馈挂起
        </p>
        {items.length > 0 && (
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            涉及 {gaps.data?.operatorCount} 位运营 · 共 {items.length} 条
          </span>
        )}
      </div>
      <AsyncPanelShell
        isLoading={gaps.isLoading}
        isError={gaps.isError}
        onRetry={() => gaps.refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={3}
        loadingColumns={4}
        emptyTitle="没有反馈缺失的档期"
      >
        <DataTable<FeedbackGapRow>
          columns={COLUMNS}
          data={items}
          rowKey={(item) => item.id}
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>
    </div>
  );
};

export default FeedbackGapsPanel;
