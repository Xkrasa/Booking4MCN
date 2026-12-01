import React, { useState } from 'react';
import { Check, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { AsyncPanelShell } from '@/components/states';
import type { PendingApprovalItem } from '@shared/admin-schedule';
import { logger } from '@/lib/logger';
import { cn } from '@/lib/utils';
import {
  useApproveBooking,
  usePendingApprovals,
} from '@/api/admin-panel-queries';

/**
 * 待审批面板。
 *
 * 迁移前：`items` + `loading` 是服务端数据的本地镜像，写入成功后靠
 * `setTimeout(300ms) → fetchApprovals()` 手动重拉。
 * 迁移后：列表来自 `usePendingApprovals`，写入由 `useApproveBooking` 承担，
 * 其 `onSuccess` 失效审批域**并连带失效排班总览域**（审批通过即形成占用，
 * 迁移前这条联动是缺的）。`flashId` 保留为纯 UI 的 300ms 高亮态。
 */
const ApprovalPanel: React.FC = () => {
  const { data, isLoading, isError, refetch } = usePendingApprovals();
  const approveMutation = useApproveBooking();

  const items = data ?? [];
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  // 逐条独立的在途集合：单值会让"换一条操作"把前一条的按钮提前放开，
  // 且前一条的 finally 会清掉后一条的 loading。
  const [actionLoading, setActionLoading] = useState<Set<string>>(new Set());
  const isActing = (id: string) => actionLoading.has(id);
  const markActing = (id: string, acting: boolean) =>
    setActionLoading((prev) => {
      const next = new Set(prev);
      if (acting) next.add(id);
      else next.delete(id);
      return next;
    });
  const [flashId, setFlashId] = useState<string | null>(null);

  const handleApprove = async (id: string) => {
    if (isActing(id)) return;
    markActing(id, true);
    try {
      const result = await approveMutation.mutateAsync({ id, action: 'approve' });
      notifyActionSuccess(result.message, '审批已通过', { id: `approval-${id}` });
      setFlashId(id);
      // 列表刷新由 mutation 的失效负责，这里只负责收起高亮态
      setTimeout(() => setFlashId(null), 300);
    } catch (error) {
      logger.error('审批失败', error);
      toast.error(extractApiErrorMessage(error, '审批失败'));
    } finally {
      markActing(id, false);
    }
  };

  const handleRejectConfirm = async (id: string) => {
    if (isActing(id)) return;
    markActing(id, true);
    try {
      const result = await approveMutation.mutateAsync({
        id,
        action: 'reject',
        reason: rejectReason || undefined,
      });
      notifyActionSuccess(result.message, '预约已驳回', { id: `approval-${id}` });
      setRejectingId(null);
      setRejectReason('');
      setFlashId(id);
      setTimeout(() => setFlashId(null), 300);
    } catch (error) {
      logger.error('驳回失败', error);
      toast.error(extractApiErrorMessage(error, '驳回失败'));
    } finally {
      markActing(id, false);
    }
  };

  const startReject = (id: string) => {
    setRejectingId(id);
    setRejectReason('');
  };

  const cancelReject = () => {
    setRejectingId(null);
    setRejectReason('');
  };

  if (!isLoading && !isError && items.length === 0) {
    return (
      <Card className="rounded-lg">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-sm font-bold text-foreground">审批面板</span>
          <span className="text-xs text-muted-foreground">暂无待审批预约</span>
        </div>
      </Card>
    );
  }

  return (
    <Card className="rounded-lg h-full">
      <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-sm font-bold">审批面板</CardTitle>
        {items.length > 0 && (
          <Badge variant="secondary" className="text-xs tabular-nums px-2 py-0.5">
            {items.length} 条待审批
          </Badge>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <AsyncPanelShell
          isLoading={isLoading}
          isError={isError}
          onRetry={() => refetch()}
          isEmpty={!items || items.length === 0}
          loadingVariant="list"
          loadingRows={3}
          emptyTitle="暂无待审批预约"
        >
          <div className="space-y-2.5 max-h-[480px] overflow-y-auto overscroll-contain">
            {items.map((item: PendingApprovalItem) => (
              <div
                key={item.id}
                className="p-3 rounded-md bg-muted/30 border border-border/60"
              >
                {/* 预约信息 */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-foreground truncate">
                      {item.streamerNickname}
                    </p>
                    <div className="flex items-center gap-2 flex-wrap mt-1">
                      <Badge variant="outline" className="rounded px-1.5 py-0.5 text-xs font-semibold">
                        {item.roomName}
                      </Badge>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {item.bookingDate}
                      </span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {item.startHour}:00-{item.endHour}:00
                      </span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        ({item.duration}h)
                      </span>
                      <span className="text-xs text-muted-foreground">
                        运营: {item.operatorName}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 驳回输入区 */}
                {rejectingId === item.id ? (
                  <div className="space-y-2 mt-2">
                    <Input
                      placeholder="请输入驳回原因"
                      value={rejectReason}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setRejectReason(e.target.value)
                      }
                      className="rounded-md h-8 text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => handleRejectConfirm(item.id)}
                        disabled={isActing(item.id)}
                        className="rounded-md h-7 px-2 text-xs bg-destructive text-destructive-foreground border-destructive"
                      >
                        {isActing(item.id) ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <X className="size-3.5" />
                        )}
                        确认驳回
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={cancelReject}
                        disabled={isActing(item.id)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 mt-2">
                    <Button
                      size="sm"
                      onClick={() => handleApprove(item.id)}
                      disabled={isActing(item.id)}
                      className={cn(
                        flashId === item.id
                          ? 'bg-tone-ok-700 text-primary-foreground border-tone-ok-700'
                          : '',
                      )}
                    >
                      {isActing(item.id) ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : flashId === item.id ? (
                        <Check className="size-3.5" />
                      ) : (
                        <Check className="size-3.5" />
                      )}
                      {flashId === item.id ? '已批准' : '批准'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => startReject(item.id)}
                      disabled={isActing(item.id)}
                    >
                      <X className="w-3 h-3" />
                      驳回
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </AsyncPanelShell>
      </CardContent>
    </Card>
  );
};

export default ApprovalPanel;
