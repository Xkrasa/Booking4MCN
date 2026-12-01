import React, { useState, useMemo } from 'react';
import {
  Loader2,
  ShieldOff,
  Ban,
  AlertTriangle,
  CheckCircle,
  Plus,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { formatHour as formatClockHour } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { HintTooltip } from '@/components/hint-tooltip';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useLiveBanList,
  useManualBanStreamer,
  useUnbanManualStreamer,
  useUnbanMonthlyStreamer,
  useWaiveLiveAttendance,
} from '@/api/admin-panel-queries';
import { cn } from '@/lib/utils';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { AsyncPanelShell } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import { FieldChip } from '@/components/business-ui/field-chip';
import type {
  LiveBannedStreamerItem,
  LiveBanViolation,
} from '@shared/live-attendance';
import BanLiftRecordsSection from '../ban/BanLiftRecordsSection';
import WaiveViolationDialog, {
  type WaiveViolationTarget,
} from '../ban/WaiveViolationDialog';

/** 考勤判定 verdict 中文映射（breach/no_show/absent 归为违约爽约类） */
const VERDICT_LABELS: Record<string, string> = {
  breach: '违约',
  no_show: '未到场',
  absent: '缺席',
  late: '迟到',
};

/** 违规明细保留 `24:00` 展示当天结束时刻 */
const formatHour = (h: number): string => formatClockHour(h, true);

/**
 * 违规场次明细行：日期 + 时段 + 判定中文 + 运营名 + 人工原因 + 豁免标记。
 * 未豁免场次带行级「豁免」按钮（onWaive 提供时）——在列表里直接选这一条豁免并填原因。
 */
const renderViolation = (
  v: LiveBanViolation,
  idx: number,
  onWaive?: (v: LiveBanViolation) => void,
): React.ReactNode => (
  <div
    key={v.bookingId || `${v.bookingDate}_${v.startHour}_${idx}`}
    className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5"
  >
    <span className="font-sans tabular-nums">{v.bookingDate}</span>
    <span className="font-sans tabular-nums">
      {formatHour(v.startHour)}-{formatHour(v.endHour)}
    </span>
    <span
      className={cn(
        'font-semibold',
        v.verdict === 'late' ? 'text-tone-attention-600' : 'text-destructive',
      )}
    >
      {VERDICT_LABELS[v.verdict] ?? v.verdict}
    </span>
    <span>运营 {v.operatorName}</span>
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
 * 主播直播间预约封禁与考勤风控管理（管理员）
 * 规则：
 * 1. 按自然月阶梯封禁：月折算违约（违约=1分，迟到2次=1分）≥ 2 尝 7 天、≥ 4 尝 14 天、≥ 5 尝 30 天，自触发当天起算、跨月不解封；
 * 2. 违约记录永久保留；管理员可解除封禁（同一次触发不再生效，新违约重新触发）；
 * 3. 支持管理员手动封禁/全站限制与解除；支持折叠/展开、按姓名/SphID 搜索筛选；
 * 4. #5 单场豁免：月阶梯封禁可切换「按场次豁免」——勾选违约场次 + 填原因（必填）+
 *    可选上传聊天记录图；豁免后该场不计入月折算分，不达标时封禁随派生重算自动解除。
 */
const LiveBanPanel: React.FC = () => {
  const { data, isLoading, isError, refetch } = useLiveBanList();
  const unbanMonthlyMutation = useUnbanMonthlyStreamer();
  const unbanManualMutation = useUnbanManualStreamer();
  const manualBanMutation = useManualBanStreamer();
  const waiveMutation = useWaiveLiveAttendance();
  const unbanningLoading =
    unbanMonthlyMutation.isPending ||
    unbanManualMutation.isPending ||
    waiveMutation.isPending;
  const manualSubmitting = manualBanMutation.isPending;

  const [searchQuery, setSearchQuery] = useState('');
  const [tabFilter, setTabFilter] = useState<
    'all' | 'monthly_auto' | 'permanent_manual'
  >('all');
  const [unbanningTarget, setUnbanningTarget] =
    useState<LiveBannedStreamerItem | null>(null);
  const [unbanReason, setUnbanReason] = useState('');
  /** 违规明细行级豁免的对话框目标（所有单场豁免统一收口到 WaiveViolationDialog） */
  const [waiveRowTarget, setWaiveRowTarget] =
    useState<WaiveViolationTarget | null>(null);

  // 手动封禁弹窗
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualNickname, setManualNickname] = useState('');
  const [manualSphId, setManualSphId] = useState('');
  const [manualReason, setManualReason] = useState('');

  const isMonthlyTarget = unbanningTarget?.banType === 'monthly_auto';

  // 统计数值
  const autoBanCount = useMemo(
    () => (data ?? []).filter((i) => i.banType === 'monthly_auto').length,
    [data],
  );
  const manualBanCount = useMemo(
    () => (data ?? []).filter((i) => i.banType === 'permanent_manual').length,
    [data],
  );

  // 过滤后的列表
  const filteredItems = useMemo(() => {
    return (data ?? []).filter((item) => {
      if (tabFilter !== 'all' && item.banType !== tabFilter) return false;
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const matchName = item.nickname.toLowerCase().includes(query);
        const matchSph = item.sphId.toLowerCase().includes(query);
        const matchReason = (item.banReason || '')
          .toLowerCase()
          .includes(query);
        if (!matchName && !matchSph && !matchReason) return false;
      }
      return true;
    });
  }, [data, tabFilter, searchQuery]);

  const openUnbanDialog = (item: LiveBannedStreamerItem) => {
    setUnbanningTarget(item);
    setUnbanReason('');
  };

  const closeUnbanDialog = () => {
    if (unbanningLoading) return;
    setUnbanningTarget(null);
  };

  // 解除封禁处理（整人解封：月阶梯可选填原因 → 写豁免记录）
  const handleConfirmUnban = async () => {
    if (!unbanningTarget) return;
    try {
      if (unbanningTarget.banType === 'monthly_auto') {
        if (!unbanningTarget.month || !unbanningTarget.banDays) {
          toast.error('该记录缺少月份/封禁天数，无法解除');
          return;
        }
        const res = await unbanMonthlyMutation.mutateAsync({
          sphId: unbanningTarget.sphId,
          nickname: unbanningTarget.nickname,
          month: unbanningTarget.month,
          banDays: unbanningTarget.banDays,
          reason: unbanReason.trim() || undefined,
        });
        notifyActionSuccess(res.message, '已解除封禁', { id: 'live-unban' });
      } else if (unbanningTarget.id) {
        const res = await unbanManualMutation.mutateAsync(unbanningTarget.id);
        notifyActionSuccess(res.message, '已解除封禁', { id: 'live-unban' });
      }
      setUnbanningTarget(null);
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '解除失败'));
    }
  };

  /** 明细行级豁免（#5）：点某条的「豁免」→ 小对话框填原因 + 可选聊天图 */
  const handleRowWaive = (v: LiveBanViolation) => {
    setWaiveRowTarget({
      domain: 'live',
      items: [
        {
          bookingId: v.bookingId,
          label: `${v.bookingDate} ${formatHour(v.startHour)}-${formatHour(v.endHour)}（${VERDICT_LABELS[v.verdict] ?? v.verdict}）`,
        },
      ],
    });
  };

  /** 封禁列表列（操作/明细列闭包 openUnbanDialog、handleRowWaive，组件内定义） */
  const banColumns: DataTableColumn<LiveBannedStreamerItem>[] = [
    {
      key: 'nickname',
      header: '主播信息',
      cell: (item) => (
        <div>
          <div className="font-bold text-foreground text-sm leading-tight">
            {item.nickname || '未填昵称'}
          </div>
          <div className="font-mono text-xs text-muted-foreground">
            {item.sphId || '-'}
          </div>
        </div>
      ),
    },
    {
      key: 'banType',
      header: '类型',
      cell: (item) =>
        item.banType === 'monthly_auto' ? (
          <FieldChip family="attention" className="text-xs font-medium">
            <AlertTriangle className="size-3 text-tone-attention-600" />
            月阶梯封禁
            {item.triggerDate
              ? `（${item.triggerDate} 起 ${item.banDays ?? '-'} 天）`
              : ''}
          </FieldChip>
        ) : (
          <FieldChip family="danger" className="text-xs font-medium">
            <Ban className="size-3 text-tone-danger-600" />
            手动封禁
          </FieldChip>
        ),
    },
    {
      key: 'violations',
      header: '触发月违约明细',
      cell: (item) =>
        item.banType === 'monthly_auto' ? (
          <div className="space-y-0.5 text-xs">
            <div>
              违约{' '}
              <span className="font-bold text-destructive">{item.breachCount}</span> 次 ·
              迟到 <span className="font-bold text-tone-attention-600">{item.lateCount}</span> 次
            </div>
            <div className="text-muted-foreground">
              月折算分：
              <span className="font-sans tabular-nums font-bold text-foreground">{item.banScore}</span> 分（≥2封7天）
            </div>
            {item.violations && item.violations.length > 0 && (
              <div className="mt-1 space-y-0.5 border-t border-border/40 pt-1">
                {item.violations.map((v, idx) => renderViolation(v, idx, handleRowWaive))}
              </div>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    {
      key: 'banReason',
      header: '封禁原因',
      cell: (item) => (
        <span className="text-muted-foreground max-w-xs truncate text-xs" title={item.banReason}>
          {item.banReason}
        </span>
      ),
    },
    {
      key: 'autoUnbanDate',
      header: '自动恢复时间',
      cell: (item) => (
        <span className="font-sans tabular-nums text-muted-foreground text-xs">
          {item.autoUnbanDate || '-'}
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
          className="h-7 text-xs text-destructive hover:bg-destructive/10 hover:border-destructive/40"
          onClick={() => openUnbanDialog(item)}
        >
          <ShieldOff className="size-3 mr-1" />
          {item.banType === 'monthly_auto' ? '解除本月封禁' : '解除限制'}
        </Button>
      ),
    },
  ];

  // 手动封禁提交
  const handleManualBanSubmit = async () => {
    if (!manualNickname.trim() && !manualSphId.trim()) {
      toast.error('主播昵称或 SphID 至少填一项');
      return;
    }
    try {
      const res = await manualBanMutation.mutateAsync({
        nickname: manualNickname.trim(),
        sphId: manualSphId.trim(),
        reason: manualReason.trim() || '管理员手动全站封禁',
      });
      notifyActionSuccess(res.message, '已添加手动封禁', { id: 'live-manual-ban' });
      setManualModalOpen(false);
      setManualNickname('');
      setManualSphId('');
      setManualReason('');
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '封禁失败'));
    }
  };

  return (
    <div className="space-y-4">
      {/* 工具过滤栏：统一使用 BookingFilterBar + 搜索 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2 border-b border-border/40">
        <BookingFilterBar<'all' | 'monthly_auto' | 'permanent_manual'>
          ariaLabel="封禁类型筛选"
          value={tabFilter}
          onChange={setTabFilter}
          options={[
            { value: 'all', label: `全部（${data?.length ?? 0}）` },
            { value: 'monthly_auto', label: `月阶梯封禁（${autoBanCount}）` },
            { value: 'permanent_manual', label: `手动全站限制（${manualBanCount}）` },
          ]}
        />

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative w-full sm:w-64">
            <Search className="size-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="搜索主播昵称、SphID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 pl-8 text-xs bg-background"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setManualModalOpen(true)}
            className="text-xs h-8 px-2.5 shrink-0"
          >
            <Plus className="size-3.5 mr-1" />
            手动封禁
          </Button>
        </div>
      </div>

      {/* 封禁阶梯规则说明：原在折叠壳的 header 里，随 header 移入内容体 */}
      <p className="text-xs text-muted-foreground">
        按自然月统计折算违约（违约=1分，迟到2次=1分）≥2封7天、≥4封14天、≥5封30天，自触发当天起算、跨月不解封；违约记录保留，解封后新违约重新触发
      </p>

      <AsyncPanelShell
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={filteredItems.length === 0}
        loadingVariant="table"
        loadingRows={6}
        loadingColumns={6}
        emptyIcon={<CheckCircle className="size-5" />}
        emptyTitle={
          searchQuery ? '未找到符合条件的主播' : '暂无处于封禁状态的主播'
        }
      >
        <DataTable<LiveBannedStreamerItem>
          columns={banColumns}
          data={filteredItems}
          rowKey={(item, idx) => item.id ?? `${item.sphId}_${item.nickname}_${idx}`}
          className="rounded-md border border-border/80"
        />
      </AsyncPanelShell>

      {/* 解除封禁 / 单场豁免对话框 */}
        <Dialog
          open={!!unbanningTarget}
          onOpenChange={(open) => {
            if (!open) closeUnbanDialog();
          }}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-foreground">
                <ShieldOff className="size-5 text-destructive" />
                解除封禁与违约限制？
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {isMonthlyTarget ? (
                  <>
                    可整体解除主播{' '}
                    <strong className="text-foreground">
                      {unbanningTarget?.nickname}
                    </strong>{' '}
                    在{' '}
                    <strong className="text-foreground">
                      {unbanningTarget?.month || '-'} 月
                    </strong>
                    的阶梯封禁（同一次触发不再生效，新增违约将重新触发）；
                    也可按场次豁免——被豁免场次不计入月折算分，不达标时封禁自动解除。
                  </>
                ) : (
                  <>
                    将从永久封禁名单中移除主播{' '}
                    <strong className="text-foreground">
                      {unbanningTarget?.nickname || unbanningTarget?.sphId}
                    </strong>
                    ，恢复其全站预约资格。
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            {unbanningTarget && (
              <div className="p-3 rounded-lg border bg-muted/30 text-xs space-y-1">
                <div>
                  主播：<strong>{unbanningTarget.nickname}</strong>{' '}
                  <span className="font-mono text-muted-foreground">
                    ({unbanningTarget.sphId || '-'})
                  </span>
                </div>
                <div>封禁原因：{unbanningTarget.banReason}</div>
                {unbanningTarget.autoUnbanDate && (
                  <div className="text-muted-foreground">
                    原定自动恢复时间：{unbanningTarget.autoUnbanDate}
                  </div>
                )}
              </div>
            )}

            {isMonthlyTarget && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">解除原因（选填）</Label>
                  <Textarea
                    value={unbanReason}
                    onChange={(e) => setUnbanReason(e.target.value)}
                    placeholder="例如：业务核实后提前解封"
                    className="text-xs min-h-16"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  如需豁免单场违约记录，请直接在列表「触发月违约明细」中点击对应场次的「豁免」。
                </p>
              </div>
            )}

            <DialogFooter>
              <Button
                variant="outline"
                onClick={closeUnbanDialog}
                disabled={unbanningLoading}
              >
                取消
              </Button>
              <Button onClick={handleConfirmUnban} disabled={unbanningLoading}>
                {unbanningLoading ? (
                  <Loader2 className="size-4 animate-spin mr-1" />
                ) : null}
                确认提前解封
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* 手动封禁弹窗 */}
        <Dialog open={manualModalOpen} onOpenChange={setManualModalOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-foreground">
                <Ban className="size-5 text-destructive" />
                手动添加主播全站封禁限制
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                手动封禁后，该主播将无法在全站发起直播间与妆造预约，直至管理员手动解封。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-2 text-xs">
              <div className="space-y-1">
                <Label className="text-xs">主播昵称</Label>
                <Input
                  placeholder="例如：主播庚"
                  value={manualNickname}
                  onChange={(e) => setManualNickname(e.target.value)}
                  className="text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">视频号 SphID（可选）</Label>
                <Input
                  placeholder="例如：sphxxxx..."
                  value={manualSphId}
                  onChange={(e) => setManualSphId(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">封禁原因</Label>
                <Input
                  placeholder="例如：多次私下爽约 / 业务整顿暂停预约"
                  value={manualReason}
                  onChange={(e) => setManualReason(e.target.value)}
                  className="text-xs"
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setManualModalOpen(false)}
                disabled={manualSubmitting}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleManualBanSubmit}
                disabled={manualSubmitting}
              >
                {manualSubmitting ? (
                  <Loader2 className="size-3.5 animate-spin mr-1" />
                ) : null}
                确认封禁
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
            notifyActionSuccess(res.message, '已豁免该场违约', { id: 'live-waive' });
            setWaiveRowTarget(null);
          } catch (error) {
            toast.error(extractApiErrorMessage(error, '豁免失败'));
          }
        }}
      />

      {/* 解封与豁免记录（#5）：留痕含原因与聊天图 */}
      <BanLiftRecordsSection domain="live" />
    </div>
  );
};

export default LiveBanPanel;
