import { useState, type FC } from 'react';
import { toast } from 'sonner';
import {
  ChevronDown,
  ChevronRight,
  Calendar as CalIcon,
  Scissors,
  Pencil,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { useMyRoles } from '@/hooks/use-user-profile';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import {
  LoadingState,
  EmptyState,
  ErrorState,
} from '@/components/states';
import { Button } from '@client/src/components/ui/button';
import { FieldChip } from '@/components/business-ui/field-chip';
import { MakeupAttendanceChip } from '@/components/schedule/MakeupAttendanceChip';
import { StatusDot } from '@client/src/components/status-dot';
import { Label } from '@client/src/components/ui/label';
import { Textarea } from '@client/src/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import {
  useCancelMakeupBooking,
  useMyMakeupBookings,
  useUpdateMakeupEffect,
} from '@/api/booking-queries';
import { BookingFilterBar, type BookingFilterOption } from '@/components/booking-filter-bar';
import {
  MAKEUP_BOOKING_TYPE_LABELS,
  type MyMakeupBookingItem,
  type UpdateMakeupEffectBody,
  isMakeupCancelNoShow,
  isMakeupBookingEnded,
} from '@shared/makeup-booking';
import type { AttendanceStatus } from '@shared/api.interface';
import { normalizeCancelReason } from '@shared/cancel-reason-labels';

const FILTERS: readonly BookingFilterOption[] = [
  { value: 'all', label: '全部' },
  { value: 'confirmed', label: '已确认' },
  { value: 'cancelled', label: '已取消' },
  { value: 'replaced', label: '被替换' },
];

const MyMakeupBookingsTab: FC = () => {
  // 妆造师仅可查看预约与提交妆造反馈，不可编辑/取消
  const { roles } = useMyRoles();
  const isArtist = roles.includes('makeup_artist') && !roles.includes('admin');
  const [filter, setFilter] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [cancelTarget, setCancelTarget] = useState<MyMakeupBookingItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [editTarget, setEditTarget] = useState<MyMakeupBookingItem | null>(null);
  const [editMakeupEffect, setEditMakeupEffect] = useState('');
  const [editAttendanceStatus, setEditAttendanceStatus] = useState<AttendanceStatus | ''>('');
  const {
    data: items = [],
    isLoading: loading,
    isError,
    refetch,
  } = useMyMakeupBookings(filter);
  const cancelMutation = useCancelMakeupBooking();
  const editMutation = useUpdateMakeupEffect();
  const cancelling = cancelMutation.isPending;
  const editing = editMutation.isPending;

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCancel = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      toast.error('请填写取消原因');
      return;
    }
    cancelMutation.mutate(
      { id: cancelTarget.id, reason: cancelReason.trim() },
      {
        onSuccess: (res) => {
          notifyActionSuccess(res.message, '预约已取消', {
            id: `makeup-cancel-${cancelTarget.id}`,
          });
          setCancelTarget(null);
          setCancelReason('');
        },
        onError: (e) => toast.error(extractApiErrorMessage(e, '取消失败')),
      },
    );
  };

  const handleEdit = async () => {
    if (!editTarget) return;
    const body: UpdateMakeupEffectBody = {
      makeupEffect: editMakeupEffect.trim(),
    };
    if (editAttendanceStatus !== '') {
      body.attendanceStatus = editAttendanceStatus;
    }
    editMutation.mutate(
      { id: editTarget.id, body },
      {
        onSuccess: (res) => {
          notifyActionSuccess(res.message, '妆造反馈已更新', {
            id: `makeup-edit-${editTarget.id}`,
          });
          setEditTarget(null);
        },
        onError: (e) => toast.error(extractApiErrorMessage(e, '更新失败')),
      },
    );
  };

  return (
    <div className="space-y-4">
      {/* 状态筛选 */}
      <BookingFilterBar options={FILTERS} value={filter} onChange={setFilter} />

      {loading ? (
        <LoadingState variant="list" rows={4} />
      ) : isError ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : items.length === 0 ? (
        <EmptyState title="暂无妆造预约记录" />
      ) : (
        <div className="divide-y divide-border">
          {items.map((it) => {
            const isOpen = expanded.has(it.id);
            return (
              <div key={it.id} className="py-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">{it.roomName}</span>
                      <StatusDot status={it.status} />
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <CalIcon className="size-3.5" />
                        {it.bookingDate}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Scissors className="size-3.5" />
                        {it.slotName}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5">
                      <span>妆造师：{it.artistName} · 关联主播：{it.associatedStreamer}</span>
                      {it.bookingType && it.bookingType !== 'streamer' && (
                        <FieldChip
                          family={it.bookingType === 'trial' ? 'type-trial' : 'type-video'}
                          className="text-xs font-semibold"
                        >
                          {MAKEUP_BOOKING_TYPE_LABELS[it.bookingType]}
                        </FieldChip>
                      )}
                    </div>
                    {it.status === 'cancelled' && it.cancelReason && (
                      <div className="text-xs text-muted-foreground">
                        取消原因：{normalizeCancelReason(it.cancelReason)}
                      </div>
                    )}
                    {it.status === 'confirmed' && it.makeupEffect && (
                      <div className="text-sm text-foreground/80">
                        上镜效果：{it.makeupEffect}
                      </div>
                    )}
                    {it.status === 'confirmed' && it.attendanceStatus && (
                      <div>
                        <MakeupAttendanceChip
                          status={it.attendanceStatus}
                          className="text-xs font-semibold"
                        />
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {it.status === 'confirmed' && !isArtist && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          className="rounded-md h-8 text-xs font-medium"
                          onClick={() => {
                            setEditTarget(it);
                            setEditMakeupEffect(it.makeupEffect ?? '');
                            const att = it.attendanceStatus;
                            setEditAttendanceStatus(
                              att === 'on_time' || att === 'late' || att === 'absent'
                                ? att
                                : '',
                            );
                          }}
                        >
                          <Pencil className="size-3.5 mr-1" />
                          编辑
                        </Button>
                        {!isMakeupBookingEnded(it.bookingDate, it.slotIndex) && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="rounded-md h-8 text-xs font-medium"
                            onClick={() => setCancelTarget(it)}
                          >
                            取消
                          </Button>
                        )}
                      </>
                    )}
                    {it.status === 'replaced' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="rounded-md h-8 text-xs font-medium"
                        onClick={() => toggleExpand(it.id)}
                      >
                        {isOpen ? (
                          <ChevronDown className="size-3.5 mr-1" />
                        ) : (
                          <ChevronRight className="size-3.5 mr-1" />
                        )}
                        详情
                      </Button>
                    )}
                  </div>
                </div>

                {it.status === 'replaced' && isOpen && (
                  <div className="mt-3 space-y-1 rounded-md bg-tone-attention-50/80 border border-tone-attention-200/80 p-3 text-sm">
                    <div className="font-bold text-xs text-tone-attention-950">评分对比</div>
                    <div className="text-xs text-muted-foreground">
                      原预约主播（被替换）：{it.associatedStreamer}
                    </div>
                    <div className="text-foreground">
                      保留方主播：{it.winnerStreamer ?? '—'}
                      {it.winnerScore !== undefined && (
                        <span className="ml-2 font-semibold text-warning">
                          {it.winnerScore}分
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 取消确认弹窗 */}
      <Dialog
        open={!!cancelTarget}
        onOpenChange={(o) => {
          if (!o) {
            setCancelTarget(null);
            setCancelReason('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认取消该预约？</DialogTitle>
            <DialogDescription>
              取消后该档位将被释放，其他妆造师可预约。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          {cancelTarget && (
            <div className="rounded-md bg-muted p-3 text-xs text-muted-foreground border border-border/60">
              {cancelTarget.roomName} · {cancelTarget.bookingDate} · {cancelTarget.slotName}
            </div>
          )}
          {cancelTarget && isMakeupCancelNoShow(cancelTarget.bookingDate, cancelTarget.slotIndex) && (
            <div className="rounded-md bg-tone-attention-50 border border-tone-attention-200 p-3 text-xs text-tone-attention-900 flex items-start gap-2">
              <AlertTriangle className="size-4 text-tone-attention-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">临期爽约警示：</span>
                当前距离档位开化已不足 2 小时，此时取消将被系统计为 <strong className="text-tone-attention-950 font-bold">1 次爽约违约</strong>。累计爽约达 2 次将失去后续妆造预约资格。
              </div>
            </div>
          )}
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              取消原因 <span className="text-destructive">*</span>
            </label>
            <Textarea
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="请填写取消原因（必填）"
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelTarget(null)}>
              再想想
            </Button>
            <Button
              variant="destructive"
              onClick={handleCancel}
              disabled={cancelling || !cancelReason.trim()}
            >
              {cancelling ? '取消中…' : '确认取消'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑上镜效果与考勤弹窗 */}
      <Dialog
        open={!!editTarget}
        onOpenChange={(o) => {
          if (!o) setEditTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>编辑上镜效果与考勤</DialogTitle>
            <DialogDescription>
              更新该预约的上镜效果描述与考勤状态。
            </DialogDescription>
          </DialogHeader>
          {editTarget && (
            <div className="rounded-md bg-muted p-3 text-xs text-muted-foreground border border-border/60">
              {editTarget.roomName} · {editTarget.bookingDate} · {editTarget.slotName}
            </div>
          )}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>上镜效果</Label>
              <Textarea
                value={editMakeupEffect}
                onChange={(e) => setEditMakeupEffect(e.target.value)}
                placeholder="请输入上镜效果描述"
                rows={3}
              />
            </div>
            <div className="space-y-2">
              <Label>考勤状态</Label>
              <Select
                value={editAttendanceStatus}
                onValueChange={(v: string) => {
                  if (v === 'on_time' || v === 'late' || v === 'absent') {
                    setEditAttendanceStatus(v);
                  } else {
                    setEditAttendanceStatus('');
                  }
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择考勤状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="on_time">准时</SelectItem>
                  <SelectItem value="late">迟到</SelectItem>
                  <SelectItem value="absent">缺席</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)}>
              取消
            </Button>
            <Button onClick={handleEdit} disabled={editing}>
              {editing ? <Loader2 className="size-4 animate-spin" /> : null}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MyMakeupBookingsTab;
