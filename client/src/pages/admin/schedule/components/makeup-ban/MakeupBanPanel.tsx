import React, { useState } from 'react';
import { Loader2, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { Button } from '@/components/ui/button';
import { HintTooltip } from '@/components/hint-tooltip';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { AsyncPanelShell } from '@/components/states';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useMakeupBanList,
  useUnbanMakeup,
  useWaiveMakeupAttendance,
} from '@/api/admin-panel-queries';
import type { MakeupBanItem, MakeupBanViolation } from '@shared/makeup-booking';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import { FieldChip } from '@/components/business-ui/field-chip';
import BanLiftRecordsSection from '../ban/BanLiftRecordsSection';
import WaiveViolationDialog, {
  type WaiveViolationTarget,
} from '../ban/WaiveViolationDialog';

/** 考勤判定 verdict 中文映射 */
const VERDICT_LABELS: Record<string, string> = {
  breach: '违约',
  no_show: '未到场',
  absent: '缺席',
  late: '迟到',
};

/**
 * 违规场次明细行：日期 + 档位名 + 妆造师 + 判定中文 + 人工原因 + 豁免标记。
 * 未豁免场次带行级「豁免」按钮（onWaive 提供时）——在列表里直接选这一条豁免并填原因。
 */
const renderViolation = (
  v: MakeupBanViolation,
  idx: number,
  onWaive?: (v: MakeupBanViolation) => void,
): React.ReactNode => (
  <div
    key={v.bookingId || `${v.bookingDate}_${v.slotIndex}_${idx}`}
    className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
  >
    <span className="font-sans tabular-nums">{v.bookingDate}</span>
    <span>{v.slotName}</span>
    <span>妆造师 {v.artistName}</span>
    <span
      className={cn(
        'font-semibold',
        v.verdict === 'late' ? 'text-tone-attention-600' : 'text-destructive',
      )}
    >
      {VERDICT_LABELS[v.verdict] ?? v.verdict}
    </span>
    {v.reason ? <span>原因：{v.reason}</span> : null}
    {v.waived ? (
      <FieldChip family="neutral" className="py-px text-xs font-semibold">
        已豁免{v.waiveReason ? `：${v.waiveReason}` : ''}
      </FieldChip>
    ) : onWaive ? (
      <HintTooltip content="豁免该场（不计入封禁累计，需填写原因）">
        <button
          type="button"
          onClick={() => onWaive(v)}
          className="font-semibold text-tone-confirmed-600 hover:underline cursor-pointer"
        >
          豁免
        </button>
      </HintTooltip>
    ) : null}
  </div>
);

/**
 * 主播妆造封禁管理（管理员）
 * 规则：全历史累计折算违约（违约 + floor(迟到/2)）≥ 4 永久封禁妆造预约；
 * 违约记录永久保留，解除须管理员操作（解封后同一次触发不再生效，新违约重新触发）。
 *
 * #5 单场豁免：弹出层内可切换「按场次豁免」——勾选违约场次 + 填原因（必填）+
 * 可选上传聊天记录图；豁免后该场不计入折算分，低于 4 分时系统自动封禁随重算自动解除。
 */
const MakeupBanPanel: React.FC = () => {
  const { data, isLoading, isError, refetch } = useMakeupBanList();
  const unbanMutation = useUnbanMakeup();
  const waiveMutation = useWaiveMakeupAttendance();

  const items = data?.items ?? [];
  const [target, setTarget] = useState<MakeupBanItem | null>(null);
  const [unbanReason, setUnbanReason] = useState('');
  /** 违规明细行级豁免的对话框目标（所有单场豁免统一收口到 WaiveViolationDialog） */
  const [waiveRowTarget, setWaiveRowTarget] =
    useState<WaiveViolationTarget | null>(null);

  const pending = unbanMutation.isPending || waiveMutation.isPending;

  const openDialog = (item: MakeupBanItem) => {
    setTarget(item);
    setUnbanReason('');
  };

  const closeDialog = () => {
    if (pending) return;
    setTarget(null);
  };

  const handleUnban = async () => {
    if (!target) return;
    try {
      const res = await unbanMutation.mutateAsync({
        id: target.id,
        reason: unbanReason.trim() || undefined,
      });
      notifyActionSuccess(res.message, '已解除妆造封禁', { id: 'makeup-unban' });
      setTarget(null);
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '解除失败'));
    }
  };

  /** 明细行级豁免（#5）：点某条的「豁免」→ 小对话框填原因 + 可选聊天图 */
  const handleRowWaive = (v: MakeupBanViolation) => {
    setWaiveRowTarget({
      domain: 'makeup',
      items: [
        {
          bookingId: v.bookingId,
          label: `${v.bookingDate} ${v.slotName}（${VERDICT_LABELS[v.verdict] ?? v.verdict}）`,
        },
      ],
    });
  };

  /** 封禁列表列（操作列闭包 openDialog/pending，明细行走 rowDetail 通栏） */
  const banColumns: DataTableColumn<MakeupBanItem>[] = [
    {
      key: 'nickname',
      header: '主播',
      cell: (item) => (
        <span className="font-medium text-foreground">
          {item.nickname}
          {item.sphId ? (
            <span className="ml-2 text-xs font-mono text-muted-foreground">
              {item.sphId}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'banReason',
      header: '封禁原因',
      cell: (item) => (
        <span className="text-muted-foreground">{item.banReason ?? '系统自动封禁'}</span>
      ),
    },
    {
      key: 'createdAt',
      header: '封禁时间',
      cell: (item) => (
        <span className="text-muted-foreground">
          {item.createdAt
            ? new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })
            : '--'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      className: 'font-sans',
      cell: (item) => (
        <Button
          variant="outline"
          size="sm"
          className="text-destructive border-destructive/40 hover:bg-destructive/10"
          disabled={pending}
          onClick={() => openDialog(item)}
        >
          <ShieldOff className="size-3 mr-1" />
          解除封禁
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          全历史累计折算违约（违约 + 迟到2次折算1次）≥ 4
          永久封禁妆造预约；违约记录永久保留，解除需管理员手动操作
        </p>
        <Button
          variant="outline"
          size="sm"
          className="text-xs h-8 px-2.5 shrink-0"
          onClick={() => void refetch()}
          disabled={isLoading}
        >
          {isLoading ? <Loader2 className="size-3.5 animate-spin mr-1" /> : null}
          刷新
        </Button>
      </div>
      <AsyncPanelShell
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={items.length === 0}
        loadingVariant="table"
        loadingRows={4}
        loadingColumns={5}
        emptyTitle="暂无封禁记录"
      >
        <DataTable<MakeupBanItem>
          columns={banColumns}
          data={items}
          rowKey={(item) => item.id}
          rowDetail={(item) =>
            item.bannedBy === '系统自动' &&
            item.violations &&
            item.violations.length > 0 ? (
              /* 系统自动封禁行：违规场次明细（随封禁行展开显示） */
              <div className="space-y-1 p-2 px-4">
                {item.violations.map((v, idx) =>
                  renderViolation(v, idx, handleRowWaive),
                )}
              </div>
            ) : null
          }
        />
      </AsyncPanelShell>

      {/* 解除封禁 / 单场豁免弹窗。原先只挂在折叠壳（full 分支）里，而所有调用点都走 tab
          早返回 —— 合并分组后它从未渲染，「解除封禁」点了没有反应。现移入内容体：
          DialogContent 内部是 DialogPortal，嵌套位置不影响渲染。 */}
      <Dialog
        open={!!target}
        onOpenChange={(o) => {
          if (!o) closeDialog();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>解除妆造封禁</DialogTitle>
            <DialogDescription>
              解除后主播【{target?.nickname ?? ''}】将恢复妆造预约资格（违约考勤记录会保留，新增违约将重新触发）。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label className="text-xs">解除原因（选填）</Label>
              <Textarea
                value={unbanReason}
                onChange={(e) => setUnbanReason(e.target.value)}
                placeholder="例如：误判核实无误后解除 / 业务沟通后恢复"
                className="text-xs min-h-16"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              如需按单场豁免违约记录，请直接在列表下方的违规明细行中点击「豁免」。
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={closeDialog} disabled={pending}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => void handleUnban()} disabled={pending}>
              {unbanMutation.isPending ? <Loader2 className="size-4 mr-1 animate-spin" /> : null}
              确认解除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 明细行级豁免对话框（#5）：在列表里直接选某条违约豁免 + 填原因 */}
      <WaiveViolationDialog
        target={waiveRowTarget}
        pending={waiveMutation.isPending}
        onClose={() => setWaiveRowTarget(null)}
        onSubmit={async ({ bookingIds, reason, imageUrl }) => {
          try {
            const res = await waiveMutation.mutateAsync({
              bookingIds,
              reason,
              imageUrl,
            });
            notifyActionSuccess(res.message, '已豁免该场违约', { id: 'makeup-waive' });
            setWaiveRowTarget(null);
          } catch (error) {
            toast.error(extractApiErrorMessage(error, '豁免失败'));
          }
        }}
      />

      {/* 解封与豁免记录（#5）：留痕含原因与聊天图 */}
      <BanLiftRecordsSection domain="makeup" />
    </div>
  );
};

export default MakeupBanPanel;
