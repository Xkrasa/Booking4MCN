import { useMemo, useState, type FC } from 'react';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { notifyActionSuccess } from '@/lib/toast-feedback';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { AsyncPanelShell } from '@/components/states';
import {
  useReviewStaff,
  useSetStaffRole,
  useSetStaffStatus,
  useStaffList,
  useUpdateStaff,
} from '@/api/admin-panel-queries';
import { cn } from '@/lib/utils';
import {
  ASSIGNABLE_ROLES,
  ROLES_REQUIRING_DOMAIN_CODE,
  STAFF_STATUS_LABELS,
  USER_ROLE_LABELS,
  type StaffMemberView,
} from '@shared/staff';
import type { UserRole } from '@shared/user-profile';
import { MAKEUP_ARTIST_OPTIONS } from '@shared/makeup-booking';
import { parseArtistSlots } from '@shared/artist-slot';
import { extractApiErrorMessage } from '@/lib/api-error';

/**
 * 人员与角色（管理端）。
 *
 * 数据源是名册（`staff` + `staff_role`），不是代码常量：管理员在这里增删角色、停用人员。
 *
 * 三条来自设计的硬约束，界面上必须体现，否则会把设计意图丢掉：
 *
 * 1. **「待分配」的判据是 `reviewed_at`**，不是「有没有角色」——每个人登录时都会自动获得
 *    `operator`，所以「有没有角色」区分不出「管理员还没处理过」。待处理的人置顶并给出提示。
 * 2. **停用调试师会释放其名下未来预约**，因此停用确认必须说明后果，并在结果里回报条数。
 *    这是「先停角色、后清预约」这条链路的唯一可见证据。
 *
 * 周六轮值开关已于 2026-11-16 取消（周末默认休息、由管理员在「时段管控」逐档加开），
 * 因此这里不再出现轮值位与「轮值组 2 人」的校验。
 */
const StaffPanel: FC = () => {
  const staff = useStaffList();
  const setStatus = useSetStaffStatus();
  const setRole = useSetStaffRole();
  const updateStaff = useUpdateStaff();
  const review = useReviewStaff();

  const [pendingDisable, setPendingDisable] = useState<StaffMemberView | null>(null);
  const [pendingRevokeDebug, setPendingRevokeDebug] = useState<StaffMemberView | null>(null);
  const [openIdDraft, setOpenIdDraft] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'active' | 'disabled'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');

  const items = useMemo(() => staff.data?.items ?? [], [staff.data]);

  const pendingCount = useMemo(
    () => items.filter((m) => m.reviewedAt === null).length,
    [items],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((m) => {
      if (statusFilter === 'pending' && m.reviewedAt !== null) return false;
      if (statusFilter === 'active' && m.status !== 'active') return false;
      if (statusFilter === 'disabled' && m.status !== 'disabled') return false;
      if (
        roleFilter !== 'all' &&
        !m.roles.some((r) => r.role === roleFilter && r.active)
      ) {
        return false;
      }
      if (q) {
        const hitName = m.name.toLowerCase().includes(q);
        const hitUid = m.userId.toLowerCase().includes(q);
        if (!hitName && !hitUid) return false;
      }
      return true;
    });
  }, [items, searchQuery, statusFilter, roleFilter]);

  const hasActiveFilter =
    Boolean(searchQuery.trim()) || statusFilter !== 'all' || roleFilter !== 'all';

  const runRole = async (
    member: StaffMemberView,
    role: UserRole,
    active: boolean,
    extra?: { domainCode?: string | null },
  ) => {
    try {
      const res = await setRole.mutateAsync({
        id: member.id,
        body: { role, active, ...extra },
      });
      notifyActionSuccess(res.message, '角色已更新', { id: `staff-role-${member.id}` });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '角色更新失败'));
    }
  };

  const runStatus = async (member: StaffMemberView, status: 'active' | 'disabled') => {
    try {
      const res = await setStatus.mutateAsync({ id: member.id, status });
      notifyActionSuccess(res.message, status === 'active' ? '已恢复在职' : '已停用', {
        id: `staff-status-${member.id}`,
      });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '状态更新失败'));
    }
  };

  const saveArtistSlots = async (
    member: StaffMemberView,
    slots: string[],
  ) => {
    try {
      const res = await updateStaff.mutateAsync({
        id: member.id,
        body: { artistSlots: slots.join(',') },
      });
      notifyActionSuccess(res.message, '工位已更新', { id: `staff-slots-${member.id}` });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '工位更新失败'));
    }
  };

  return (
    <>
      <div className="space-y-3">
        {items.length > 0 && (
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between pb-2 border-b border-border/40">
            <BookingFilterBar<'all' | 'pending' | 'active' | 'disabled'>
              ariaLabel="人员状态筛选"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: `全部（${items.length}）` },
                { value: 'pending', label: `待分配（${pendingCount}）` },
                { value: 'active', label: '在职' },
                { value: 'disabled', label: '已停用' },
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={roleFilter}
                onValueChange={(v) => setRoleFilter(v as 'all' | UserRole)}
              >
                <SelectTrigger className="h-8 w-32 text-xs">
                  <SelectValue placeholder="按角色筛选" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs">
                    全部角色
                  </SelectItem>
                  {ASSIGNABLE_ROLES.map((role) => (
                    <SelectItem key={role} value={role} className="text-xs">
                      {USER_ROLE_LABELS[role]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative w-full sm:w-56">
                <Search className="size-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索姓名或用户 ID..."
                  className="h-8 pl-8 text-xs bg-background"
                />
              </div>
            </div>
          </div>
        )}

        <AsyncPanelShell
          isLoading={staff.isLoading}
          isError={staff.isError}
          onRetry={() => staff.refetch()}
          isEmpty={filteredItems.length === 0}
          loadingVariant="table"
          loadingRows={4}
          loadingColumns={4}
          emptyTitle={hasActiveFilter ? '未找到匹配的人员' : '还没有人员记录'}
          emptyDescription={
            hasActiveFilter
              ? '可尝试调整筛选条件或清空搜索关键词。'
              : '用户首次登录时会自动登记到名册，之后可在此分配角色。'
          }
        >
          {filteredItems.map((member) => (
          <div
            key={member.id}
            className={cn(
              'rounded-lg border border-border bg-card px-4 py-3.5 space-y-3',
              member.status === 'disabled' && 'opacity-70',
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold leading-tight tracking-tight text-foreground">
                    {member.name}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      'rounded px-1.5 text-xs font-semibold',
                      member.status === 'active'
                        ? 'border-tone-ok-200 bg-tone-ok-50/80 text-tone-ok-800'
                        : 'border-border bg-muted/40 text-muted-foreground',
                    )}
                  >
                    {STAFF_STATUS_LABELS[member.status]}
                  </Badge>
                  {member.reviewedAt === null && (
                    <Badge
                      variant="outline"
                      className="rounded border-tone-attention-200 bg-tone-attention-100/90 px-1.5 text-xs font-semibold text-tone-attention-800"
                    >
                      待分配
                    </Badge>
                  )}
                </div>
                <p className="mt-1 font-mono text-xs text-muted-foreground truncate">
                  {member.userId} · 最近登录 {formatStamp(member.lastSeenAt)}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {member.reviewedAt === null && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={review.isPending}
                    onClick={async () => {
                      try {
                        const res = await review.mutateAsync(member.id);
                        notifyActionSuccess(res.message, '已标记为已处理', {
                          id: `staff-review-${member.id}`,
                        });
                      } catch (error) {
                        toast.error(extractApiErrorMessage(error, '操作失败'));
                      }
                    }}
                  >
                    确认已处理
                  </Button>
                )}
                {member.status === 'active' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setPendingDisable(member)}
                  >
                    停用
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={setStatus.isPending}
                    onClick={() => runStatus(member, 'active')}
                  >
                    恢复在职
                  </Button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">
                角色
              </Label>
              <div className="flex flex-wrap gap-2">
                {ASSIGNABLE_ROLES.map((role) => {
                  const assigned = member.roles.find((item) => item.role === role);
                  const active = Boolean(assigned?.active);
                  return (
                    <Button
                      key={role}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      disabled={setRole.isPending}
                      onClick={() => {
                        if (role === 'debug_technician' && active) {
                          setPendingRevokeDebug(member);
                          return;
                        }
                        void runRole(member, role, !active);
                      }}
                    >
                      {USER_ROLE_LABELS[role]}
                    </Button>
                  );
                })}
              </div>
            </div>

            {member.roles.some(
              (role) => role.role === 'makeup_artist' && role.active,
            ) && (
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium text-muted-foreground">
                    负责工位
                  </Label>
                  <div className="flex flex-wrap gap-2">
                    {MAKEUP_ARTIST_OPTIONS.map((slot) => {
                      const checked = parseArtistSlots(
                        member.artistSlots,
                      ).includes(slot);
                      return (
                        <Button
                          key={slot}
                          type="button"
                          size="sm"
                          variant={checked ? 'default' : 'outline'}
                          disabled={updateStaff.isPending}
                          onClick={() => {
                            const current = parseArtistSlots(
                              member.artistSlots,
                            );
                            const next = checked
                              ? current.filter((item) => item !== slot)
                              : [...current, slot];
                            void saveArtistSlots(member, next);
                          }}
                        >
                          {slot}
                        </Button>
                      );
                    })}
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  可录入对应工位考勤与妆造图
                </p>
              </div>
            )}

            {member.roles.some(
              (role) => role.role === 'debug_technician' && role.active,
            ) && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-muted-foreground">
                  域内标识
                </span>
                <code className="rounded border border-border bg-muted/40 px-2 py-1 font-mono text-xs text-foreground">
                  {member.roles.find((r) => r.role === 'debug_technician')
                    ?.domainCode || '自动生成'}
                </code>
                <p className="text-xs text-muted-foreground">
                  只读稳定标识（历史预约与维保记录依赖此值，不可修改）
                </p>
              </div>
            )}

            {member.roles.some(
              (role) =>
                ROLES_REQUIRING_DOMAIN_CODE.includes(role.role) && role.active,
            ) && (() => {
              const savedOpenId = member.openId ?? '';
              const draftVal = openIdDraft[member.id] ?? savedOpenId;
              const isDirty = draftVal.trim() !== savedOpenId;
              const clearDraft = () =>
                setOpenIdDraft((prev) => {
                  const next = { ...prev };
                  delete next[member.id];
                  return next;
                });
              return (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">
                      通知 open_id
                    </Label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        className="h-8 w-72 font-mono text-xs"
                        placeholder="选填，填写飞书 open_id（ou_xxx）用于接收文本通知"
                        value={draftVal}
                        onChange={(event) =>
                          setOpenIdDraft((prev) => ({
                            ...prev,
                            [member.id]: event.target.value,
                          }))
                        }
                      />
                      {isDirty && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs"
                            disabled={updateStaff.isPending}
                            onClick={async () => {
                              try {
                                const res = await updateStaff.mutateAsync({
                                  id: member.id,
                                  body: { openId: draftVal.trim() },
                                });
                                notifyActionSuccess(res.message, 'open_id 已保存', {
                                  id: `staff-openid-${member.id}`,
                                });
                                clearDraft();
                              } catch (error) {
                                toast.error(extractApiErrorMessage(error, '更新失败'));
                                clearDraft();
                              }
                            }}
                          >
                            保存
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs"
                            disabled={updateStaff.isPending}
                            onClick={clearDraft}
                          >
                            取消
                          </Button>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      仅在自动解析失败时手填本应用视角 open_id（ou_…）
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>
        ))}
        </AsyncPanelShell>
      </div>

      <Dialog
        open={pendingRevokeDebug !== null}
        onOpenChange={(next) => {
          if (!next) setPendingRevokeDebug(null);
        }}
      >
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>关闭「{pendingRevokeDebug?.name}」的调试师角色？</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p className="text-tone-attention-800">
              关闭调试师角色会
              <strong className="font-bold">立即释放其名下所有未来的调试预约</strong>
              （已开始与已过去的不动），并通知对应运营。这一步不可撤销。
            </p>
            <p>该成员的其他角色与在职状态不受影响。</p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingRevokeDebug(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={setRole.isPending}
              onClick={async () => {
                const target = pendingRevokeDebug;
                setPendingRevokeDebug(null);
                if (target) await runRole(target, 'debug_technician', false);
              }}
            >
              确认关闭角色
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingDisable !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDisable(null);
        }}
      >
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>停用「{pendingDisable?.name}」？</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>停用后该人员不再拥有任何角色，其姓名与历史记录仍会保留。</p>
            {pendingDisable?.roles.some(
              (role) => role.role === 'debug_technician' && role.active,
            ) && (
              <p className="text-tone-attention-800">
                他是调试师：停用会
                <strong className="font-bold">释放他名下未来的调试预约</strong>
                （已开始与已过去的不动），并通知对应运营。这一步不可撤销。
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingDisable(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={setStatus.isPending}
              onClick={async () => {
                const target = pendingDisable;
                setPendingDisable(null);
                if (target) await runStatus(target, 'disabled');
              }}
            >
              确认停用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

};

function formatStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default StaffPanel;