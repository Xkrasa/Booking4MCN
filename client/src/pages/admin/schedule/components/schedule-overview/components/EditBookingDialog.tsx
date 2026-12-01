import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { ScheduleCell } from '@shared/admin-schedule';

/** 流程状态中文（二次确认摘要用） */
const BOOKING_STATUS_LABELS: Record<string, string> = {
  confirmed: '已确认',
  pending_approval: '待审批',
  cancelled: '已取消',
  replaced: '已替换',
};

/** 考勤判定中文（二次确认摘要用） */
const ATTENDANCE_LABELS: Record<string, string> = {
  on_time: '守约',
  late: '迟到',
  breach: '违约',
};

interface EditBookingDialogProps {
  editTarget: ScheduleCell | null;
  editDate: string;
  editStart: string;
  editEnd: string;
  editNickname: string;
  editStatus: string;
  editAttendanceStatus?: string;
  /** 人工原因（#15，选填；只标注原因不改判也可保存） */
  editAttendanceReason?: string;
  /** 取消原因（选「已取消」时必填，服务端强制校验） */
  editCancelReason?: string;
  editSaving: boolean;
  onEditDateChange: (v: string) => void;
  onEditStartChange: (v: string) => void;
  onEditEndChange: (v: string) => void;
  onEditNicknameChange: (v: string) => void;
  onEditStatusChange: (v: string) => void;
  onEditAttendanceStatusChange?: (v: string) => void;
  onEditAttendanceReasonChange?: (v: string) => void;
  onEditCancelReasonChange?: (v: string) => void;
  onClose: () => void;
  onSave: () => void;
  deleteTarget: ScheduleCell | null;
  deleting: boolean;
  onDeleteTargetChange: (t: ScheduleCell | null) => void;
  onDelete: () => void;
}

/** 管理员编辑排班弹窗 + 删除排班确认弹窗 */
export function EditBookingDialog({
  editTarget,
  editDate,
  editStart,
  editEnd,
  editNickname,
  editStatus,
  editAttendanceStatus,
  editAttendanceReason,
  editCancelReason,
  editSaving,
  onEditDateChange,
  onEditStartChange,
  onEditEndChange,
  onEditNicknameChange,
  onEditStatusChange,
  onEditAttendanceStatusChange,
  onEditAttendanceReasonChange,
  onEditCancelReasonChange,
  onClose,
  onSave,
  deleteTarget,
  deleting,
  onDeleteTargetChange,
  onDelete,
}: EditBookingDialogProps) {
  /** 保存二次确认（#12）：改字段直接影响排班与考勤，先确认再提交 */
  const [saveConfirmOpen, setSaveConfirmOpen] = useState(false);

  /** 变更摘要（原值 → 新值，仅列出实际变化的字段；日期无原值参照，随头部展示） */
  const changeSummary: Array<{ label: string; from: string; to: string }> = [];
  if (editTarget) {
    if (editTarget.startHour != null && editTarget.endHour != null) {
      const from = `${editTarget.startHour}:00–${editTarget.endHour}:00`;
      const to = `${editStart}:00–${editEnd}:00`;
      if (from !== to) changeSummary.push({ label: '时段', from, to });
    }
    const origNickname = editTarget.streamerNickname ?? '';
    if (origNickname !== editNickname) {
      changeSummary.push({ label: '主播', from: origNickname || '（空）', to: editNickname || '（空）' });
    }
    if ((editTarget.status ?? '') !== editStatus) {
      changeSummary.push({
        label: '流程状态',
        from: BOOKING_STATUS_LABELS[editTarget.status ?? ''] ?? editTarget.status ?? '（空）',
        to: BOOKING_STATUS_LABELS[editStatus] ?? editStatus,
      });
    }
    if (onEditAttendanceStatusChange && editAttendanceStatus && editAttendanceStatus !== 'default') {
      const current =
        editTarget.streamerStatus === 'breach'
          ? 'breach'
          : editTarget.streamerStatus === 'late'
            ? 'late'
            : editTarget.streamerStatus === 'normal'
              ? 'on_time'
              : '';
      if (current && current !== editAttendanceStatus) {
        changeSummary.push({
          label: '考勤判定',
          from: ATTENDANCE_LABELS[current] ?? current,
          to: ATTENDANCE_LABELS[editAttendanceStatus] ?? editAttendanceStatus,
        });
      }
    }
    const origReason = (editTarget.attendanceReason ?? '').trim();
    const nextReason = (editAttendanceReason ?? '').trim();
    if (onEditAttendanceReasonChange && origReason !== nextReason) {
      changeSummary.push({
        label: '人工原因',
        from: origReason || '（未标注）',
        to: nextReason || '（清空）',
      });
    }
  }

  return (
    <>
      {/* 编辑排班弹窗 */}
      <Dialog open={!!editTarget} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-lg bg-card">
          <DialogHeader>
            <DialogTitle>编辑排班</DialogTitle>
          </DialogHeader>
          {editTarget && (
            <div className="space-y-4 pt-1">
              {/* 主播履约状态摘要 */}
              {editTarget.streamerStatus && (
                <div
                  className={cn(
                    'rounded-md px-3 py-2.5 text-xs space-y-1',
                    editTarget.streamerStatus === 'breach'
                      ? 'bg-tone-breach-50/70 border border-tone-breach-200 text-tone-breach-950'
                      : editTarget.streamerStatus === 'late'
                        ? 'bg-tone-attention-50/70 border border-tone-attention-200 text-tone-attention-950'
                        : 'bg-muted/55 text-foreground',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <span
                        className={cn(
                          'inline-block size-2 rounded-full shrink-0',
                          editTarget.streamerStatus === 'breach'
                            ? 'bg-tone-breach-600'
                            : editTarget.streamerStatus === 'late'
                              ? 'bg-tone-attention-600'
                              : 'bg-tone-ok-600',
                        )}
                      />
                      <span>
                        主播履约判定：
                        {editTarget.streamerStatus === 'breach'
                          ? '违约'
                          : editTarget.streamerStatus === 'late'
                            ? '迟到'
                            : '履约正常'}
                      </span>
                    </span>
                    {editTarget.operatorName && (
                      <span className="text-xs text-muted-foreground truncate">
                        运营：{editTarget.operatorName}
                        {editTarget.operatorGroup ? ` · ${editTarget.operatorGroup}` : ''}
                      </span>
                    )}
                  </div>

                  {editTarget.streamerStatusReason && (
                    <div className="text-xs text-muted-foreground leading-relaxed">
                      判定原因：{editTarget.streamerStatusReason}
                    </div>
                  )}

                  {editTarget.attendanceReason ? (
                    <div className="text-xs text-muted-foreground leading-relaxed">
                      人工标注：{editTarget.attendanceReason}
                    </div>
                  ) : null}

                  {(editTarget.actualDuration != null || editTarget.actualRevenue != null) && (
                    <div className="pt-1 flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
                      {editTarget.actualDuration != null && (
                        <span>实播时长 {Number(editTarget.actualDuration).toFixed(1)}h</span>
                      )}
                      {editTarget.actualRevenue != null && (
                        <span>
                          实播流水 ¥{Number(editTarget.actualRevenue).toLocaleString('zh-CN')}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>排班日期</Label>
                  <Input type="date" value={editDate} onChange={(e) => onEditDateChange(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>主播昵称</Label>
                  <Input
                    value={editNickname}
                    onChange={(e) => onEditNicknameChange(e.target.value)}
                    placeholder="主播昵称"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>开始时间</Label>
                  <Select value={editStart} onValueChange={onEditStartChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择开始时段" />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, i) => (
                        <SelectItem key={i} value={String(i)}>
                          {String(i).padStart(2, '0')}:00
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>结束时间</Label>
                  <Select value={editEnd} onValueChange={onEditEndChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择结束时段" />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => (
                        <SelectItem key={h} value={String(h)}>
                          {h === 24 ? '24:00（当日收播）' : `${String(h).padStart(2, '0')}:00`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>预约流程状态</Label>
                <Select value={editStatus} onValueChange={onEditStatusChange}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择预约状态" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="confirmed">已确认</SelectItem>
                    <SelectItem value="pending_approval">待审批</SelectItem>
                    <SelectItem value="cancelled">已取消</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* 取消原因：经改时段取消必填（服务端强制校验），选「已取消」时出现 */}
              {editStatus === 'cancelled' && (
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">
                    取消原因 <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    value={editCancelReason ?? ''}
                    onChange={(e) => onEditCancelReasonChange?.(e.target.value)}
                    placeholder="填写取消原因（经改时段取消必填）"
                  />
                </div>
              )}

              {onEditAttendanceStatusChange && (
                <div className="space-y-3 pt-4 border-t border-border">
                  <Label className="text-sm font-medium text-foreground block">
                    主播考勤履约状态调整
                  </Label>
                  <Select value={editAttendanceStatus || 'default'} onValueChange={onEditAttendanceStatusChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择考勤状态" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">保持现有判定（不单独修改）</SelectItem>
                      <SelectItem value="on_time">准时到岗 / 正常履约</SelectItem>
                      <SelectItem value="late">迟到 ≤15 分钟</SelectItem>
                      <SelectItem value="breach">违约 / 严重迟到</SelectItem>
                    </SelectContent>
                  </Select>
                  {/* 人工原因（#15）：选填；只标注原因、不改判也能保存 */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">
                      人工备注原因
                    </Label>
                    <Input
                      value={editAttendanceReason ?? ''}
                      onChange={(e) =>
                        onEditAttendanceReasonChange?.(e.target.value)
                      }
                      placeholder="选填，仅标注不改判也可保存（如：堵车 / 设备故障）"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setSaveConfirmOpen(false);
                onClose();
              }}
            >
              取消
            </Button>
            <Button
              onClick={() => setSaveConfirmOpen(true)}
              disabled={editSaving}
            >
              {editSaving ? <Loader2 className="size-4 mr-1 animate-spin" /> : null}
              保存修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 保存二次确认（#12）：列出实际变更项，确认后才提交（服务端同步写审计） */}
      <AlertDialog open={saveConfirmOpen} onOpenChange={setSaveConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认保存本次修改？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <span className="block">
                  {editDate ? `${editDate} ` : ''}
                  {editTarget?.streamerNickname ?? ''} · 保存后立即生效并写入审计日志。
                </span>
                {changeSummary.length > 0 ? (
                  <div className="rounded-lg border border-border bg-muted/30 p-2.5 space-y-1.5">
                    {changeSummary.map((item) => (
                      <div key={item.label} className="text-xs flex items-start gap-2">
                        <span className="font-medium shrink-0 w-16">{item.label}</span>
                        <span className="text-muted-foreground line-through decoration-muted-foreground/40 break-all">
                          {item.from}
                        </span>
                        <span className="text-muted-foreground shrink-0">→</span>
                        <span className="font-medium text-foreground break-all">{item.to}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="block text-xs">
                    未检测到字段变更，仍将以当前表单值提交。
                  </span>
                )}
                {editStatus === 'cancelled' && (
                  <span className="block text-destructive text-xs font-medium">
                    注意：保存后该预约将标记为取消，时段随即释放。
                  </span>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>再想想</AlertDialogCancel>
            <AlertDialogAction
              className={cn(editStatus === 'cancelled' && 'bg-destructive text-destructive-foreground hover:bg-destructive/90')}
              onClick={() => {
                setSaveConfirmOpen(false);
                onSave();
              }}
            >
              确认保存
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 删除排班确认弹窗 */}
      <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && onDeleteTargetChange(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>确认删除该排班？</DialogTitle>
            <DialogDescription>
              将标记该预约为取消，该时段随即释放可重新预约。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <div className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
              {deleteTarget.streamerNickname} · {deleteTarget.startHour}:00–{deleteTarget.endHour}:00
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => onDeleteTargetChange(null)}>
              再想想
            </Button>
            <Button variant="destructive" onClick={onDelete} disabled={deleting}>
              {deleting ? <Loader2 className="size-4 mr-1 animate-spin" /> : null}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
