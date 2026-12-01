import React, { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { AsyncPanelShell } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import { FieldChip } from '@/components/business-ui/field-chip';
import {
  useDebugBanList,
  useLiftDebugBan,
  useResolveDebugBanAppeal,
} from '@/api/booking-queries';
import { DEBUG_BAN_TIER_LABELS, type DebugBanItem } from '@shared/debug-booking';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';

/**
 * 调试封禁与申诉（归属「调试管理」第 3 个页签）：
 * 封禁对象是运营，含触发场次；可解除封禁、裁定申诉。
 */
const BanAppealPanel: React.FC = () => {
  const bans = useDebugBanList();
  const liftBan = useLiftDebugBan();
  const resolveAppeal = useResolveDebugBanAppeal();

  const [actionTarget, setActionTarget] = useState<
    { kind: 'lift' | 'approve' | 'reject'; ban: DebugBanItem } | null
  >(null);
  const [actionReason, setActionReason] = useState('');

  const runAction = async () => {
    if (!actionTarget) return;
    const { kind, ban } = actionTarget;
    if (kind !== 'reject' && !actionReason.trim()) {
      toast.error(kind === 'lift' ? '请填写解除原因' : '请填写通过说明');
      return;
    }
    try {
      const res =
        kind === 'lift'
          ? await liftBan.mutateAsync({ id: ban.id, reason: actionReason.trim() })
          : await resolveAppeal.mutateAsync({
              id: ban.id,
              approved: kind === 'approve',
              reason: actionReason.trim() || undefined,
            });
      notifyActionSuccess(
        res.message,
        kind === 'lift' ? '已解除封禁' : kind === 'approve' ? '申诉已通过' : '申诉已驳回',
        { id: `debug-ban-${ban.id}` },
      );
      setActionTarget(null);
      setActionReason('');
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '操作失败'));
    }
  };

  const columns: DataTableColumn<DebugBanItem>[] = [
    {
      key: 'operatorName',
      header: '运营',
      cell: (ban) => (
        <span className="text-xs font-bold text-foreground">{ban.operatorName}</span>
      ),
    },
    {
      key: 'tier',
      header: '封禁档位',
      cell: (ban) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <FieldChip
            family={ban.active ? 'breach' : 'neutral'}
            className="text-xs font-semibold"
          >
            {DEBUG_BAN_TIER_LABELS[ban.tier]}
            {ban.active ? ' · 生效中' : ' · 已失效'}
          </FieldChip>
          <span className="text-xs text-muted-foreground tabular-nums">
            爽约 {ban.noShowCount}/{ban.threshold}
          </span>
        </div>
      ),
    },
    {
      key: 'triggerBooking',
      header: '触发场次',
      cell: (ban) =>
        ban.triggerBooking ? (
          <div className="text-xs text-muted-foreground space-y-0.5">
            <div className="font-sans tabular-nums text-foreground">
              {ban.triggerBooking.bookingDate} {ban.triggerBooking.slotName}
            </div>
            <div>{ban.triggerBooking.streamerNickname}</div>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
    {
      key: 'appeal',
      header: '申诉状态与说明',
      cell: (ban) => (
        <div className="space-y-1">
          {ban.appealStatus === 'pending' && (
            <FieldChip family="attention" className="text-xs font-semibold">
              待处理申诉
            </FieldChip>
          )}
          {ban.appealStatus === 'approved' && (
            <FieldChip family="ok" className="text-xs font-medium">
              申诉已通过
            </FieldChip>
          )}
          {ban.appealStatus === 'rejected' && (
            <FieldChip family="neutral" className="text-xs font-medium">
              申诉已驳回
            </FieldChip>
          )}
          {ban.appealStatus === 'none' && (
            <span className="text-xs text-muted-foreground">未申诉</span>
          )}
          {ban.appealReason ? (
            <div className="text-xs text-muted-foreground max-w-xs truncate" title={ban.appealReason}>
              {ban.appealReason}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (ban) => (
        <div className="inline-flex flex-wrap justify-end gap-1.5">
          {ban.appealStatus === 'pending' && (
            <>
              <Button
                type="button"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  setActionTarget({ kind: 'approve', ban });
                  setActionReason(ban.appealReason ?? '');
                }}
              >
                通过并解除
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  setActionTarget({ kind: 'reject', ban });
                  setActionReason('');
                }}
              >
                驳回
              </Button>
            </>
          )}
          {ban.status === 'active' && ban.appealStatus !== 'pending' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => {
                setActionTarget({ kind: 'lift', ban });
                setActionReason('');
              }}
            >
              解除封禁
            </Button>
          )}
        </div>
      ),
    },
  ];

  const items = bans.data?.items ?? [];

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        封禁对象是调试预约运营；定时档到期自动失效，永久档需管理员人工解除
      </p>
      <AsyncPanelShell
        isLoading={bans.isLoading}
        isError={bans.isError}
        onRetry={() => bans.refetch()}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={3}
        loadingColumns={5}
        emptyTitle="暂无调试封禁记录"
      >
        <DataTable<DebugBanItem>
          columns={columns}
          data={items}
          rowKey={(ban) => ban.id}
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>

      <Dialog
        open={!!actionTarget}
        onOpenChange={(open) => {
          if (!open) {
            setActionTarget(null);
            setActionReason('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {actionTarget?.kind === 'lift'
                ? '解除封禁'
                : actionTarget?.kind === 'approve'
                  ? '通过申诉并解除'
                  : '驳回申诉'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {actionTarget?.ban.operatorName} ·{' '}
              {actionTarget ? DEBUG_BAN_TIER_LABELS[actionTarget.ban.tier] : ''}
            </p>
            <Label htmlFor="ban-action-reason" className="text-xs">
              {actionTarget?.kind === 'reject' ? '驳回说明（选填）' : '说明（必填）'}
            </Label>
            <Textarea
              id="ban-action-reason"
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              解除封禁不改变累计爽约次数，后续命中新阈值仍会再次触发。
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setActionTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={runAction}
              disabled={liftBan.isPending || resolveAppeal.isPending}
            >
              确认
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default BanAppealPanel;
