import { useState } from 'react';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { FieldChip } from '@/components/business-ui/field-chip';
import { Button } from '@/components/ui/button';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import { useAwaitingConfirmation } from '@/api/booking-queries';
import { AsyncPanelShell } from '@/components/states';
import DebugConfirmDialog from '@/pages/debug-booking/DebugConfirmDialog';

type AwaitingRow = NonNullable<
  ReturnType<typeof useAwaitingConfirmation>['data']
>['items'][number];

/**
 * 待确认档期：档期已结束但调试师尚未确认时，管理员代为补录。
 * 补录复用调试确认弹窗：同一个接口、同一套校验。
 */
const AwaitingConfirmationPanel: React.FC = () => {
  const awaiting = useAwaitingConfirmation();

  const [confirmTarget, setConfirmTarget] = useState<{
    id: string;
    bookingDate: string;
    slotName: string;
    streamerNickname: string;
    operatorName: string;
  } | null>(null);

  const items = awaiting.data?.items ?? [];

  const columns: DataTableColumn<AwaitingRow>[] = [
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
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-foreground">
            {item.streamerNickname}
          </span>
          {item.isOnlineStreamer === true && (
            <FieldChip family="type-online" className="text-xs">
              线上主播
            </FieldChip>
          )}
        </div>
      ),
    },
    {
      key: 'technicianName',
      header: '调试师',
      cell: (item) => <span className="text-xs text-foreground">{item.technicianName}</span>,
    },
    {
      key: 'operatorName',
      header: '运营',
      cell: (item) => (
        <span className="text-xs text-muted-foreground">{item.operatorName}</span>
      ),
    },
    {
      key: 'status',
      header: '时效',
      cell: (item) =>
        item.overdue ? (
          <FieldChip family="breach" className="text-xs font-semibold">
            超 24 小时未确认
          </FieldChip>
        ) : (
          <FieldChip family="attention" className="text-xs font-medium">
            待确认
          </FieldChip>
        ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (item) => (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => setConfirmTarget(item)}
        >
          代为补录
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        档期已结束但调试师尚未确认时，管理员可在此代为补录到场判定
      </p>
      <AsyncPanelShell
        isLoading={awaiting.isLoading}
        isError={awaiting.isError}
        onRetry={() => awaiting.refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={3}
        loadingColumns={6}
        emptyTitle="没有待确认的档期"
      >
        <DataTable<AwaitingRow>
          columns={columns}
          data={items}
          rowKey={(item) => item.id}
          rowClassName={(item) =>
            item.overdue ? 'bg-tone-attention-50/40' : undefined
          }
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>

      <DebugConfirmDialog
        target={confirmTarget}
        onClose={() => setConfirmTarget(null)}
        onConfirmed={(res) =>
          notifyActionSuccess(res.message, '调试结果已确认', { id: 'debug-confirm' })
        }
      />
    </div>
  );
};

export default AwaitingConfirmationPanel;
