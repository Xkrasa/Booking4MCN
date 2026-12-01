import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { useDeleteAdminBooking } from '@/api/booking-queries';
import { cancelMakeupBooking } from '@/api/makeup-booking';
import { forceDeleteAdminMakeupBooking } from '@/api/admin-schedule';
import type { ScheduleCell } from '@shared/admin-schedule';

export interface UseScheduleDeleteDialogsParams {
  refreshWeekly: () => Promise<void>;
  isAdmin: boolean;
}

/** 排班总览：直播删除确认 + 妆造强制取消两个破坏性弹窗状态机 */
export function useScheduleDeleteDialogs({
  refreshWeekly,
  isAdmin,
}: UseScheduleDeleteDialogsParams) {
  const [deleteTarget, setDeleteTarget] = useState<ScheduleCell | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [cancelMakeupTarget, setCancelMakeupTarget] = useState<ScheduleCell | null>(null);
  const [cancelMakeupReason, setCancelMakeupReason] = useState('管理员手动取消');
  const [cancelingMakeup, setCancelingMakeup] = useState(false);

  const deleteBookingMutation = useDeleteAdminBooking();

  const handleDelete = async () => {
    if (!deleteTarget?.bookingId) return;
    setDeleting(true);
    try {
      const res = await deleteBookingMutation.mutateAsync(deleteTarget.bookingId);
      notifyActionSuccess(res.message, '排班已删除', { id: 'schedule-delete' });
      setDeleteTarget(null);
      await refreshWeekly();
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  const openCancelMakeup = useCallback((cell: ScheduleCell) => {
    setCancelMakeupTarget(cell);
    setCancelMakeupReason('管理员手动取消');
  }, []);

  const closeCancelMakeup = useCallback(() => setCancelMakeupTarget(null), []);

  const handleCancelMakeup = async () => {
    if (!cancelMakeupTarget?.bookingId) return;
    const reason = cancelMakeupReason.trim();
    if (!reason) {
      toast.error('请填写取消原因');
      return;
    }
    setCancelingMakeup(true);
    try {
      const res = isAdmin
        ? await forceDeleteAdminMakeupBooking(cancelMakeupTarget.bookingId, reason)
        : await cancelMakeupBooking(cancelMakeupTarget.bookingId, reason);
      notifyActionSuccess(res.message, '预约已取消', { id: 'makeup-cancel' });
      setCancelMakeupTarget(null);
      setCancelMakeupReason('管理员手动取消');
      await refreshWeekly();
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '取消失败'));
    } finally {
      setCancelingMakeup(false);
    }
  };

  return {
    deleteTarget,
    setDeleteTarget,
    deleting,
    handleDelete,
    cancelMakeupTarget,
    cancelMakeupReason,
    setCancelMakeupReason,
    cancelingMakeup,
    openCancelMakeup,
    closeCancelMakeup,
    handleCancelMakeup,
  };
}
