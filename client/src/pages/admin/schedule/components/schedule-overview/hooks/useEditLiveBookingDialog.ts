import { useCallback, useMemo, useState } from 'react';
import type { Dayjs } from 'dayjs';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { useUpdateAdminBooking } from '@/api/booking-queries';
import type { ScheduleCell, ScheduleResponse } from '@shared/admin-schedule';
import {
  EMPTY_EDIT_BOOKING_FORM,
  deriveEditBookingInitialState,
  makeEditFormSetters,
  syncLiveBookingAttendance,
  validateLiveBookingEditInput,
  type EditLiveBookingFormState,
} from './edit-live-booking-helpers';

export interface UseEditLiveBookingDialogParams {
  refreshWeekly: () => Promise<void>;
  weekDays: Dayjs[];
  dailySchedule: Record<string, ScheduleResponse>;
  selectedRoomId: string | null;
  gridType: 'streamer' | 'makeup';
}

/** 排班总览：管理员编辑直播排班弹窗（改时段保存与考勤同步解耦） */
export function useEditLiveBookingDialog({
  refreshWeekly,
  weekDays,
  dailySchedule,
  selectedRoomId,
  gridType,
}: UseEditLiveBookingDialogParams) {
  const [target, setTarget] = useState<ScheduleCell | null>(null);
  const [form, setForm] = useState<EditLiveBookingFormState>(EMPTY_EDIT_BOOKING_FORM);
  const [saving, setSaving] = useState(false);

  const updateBookingMutation = useUpdateAdminBooking();
  const setters = useMemo(() => makeEditFormSetters(setForm), []);

  const open = useCallback(
    (cell: ScheduleCell, fallbackDate?: string) => {
      setTarget(cell);
      setForm(
        deriveEditBookingInitialState(
          cell,
          weekDays,
          dailySchedule,
          selectedRoomId,
          fallbackDate,
        ),
      );
    },
    [weekDays, dailySchedule, selectedRoomId],
  );

  const close = useCallback(() => setTarget(null), []);

  const save = async () => {
    if (!target?.bookingId) return;
    const validation = validateLiveBookingEditInput(form);
    if (validation.valid === false) {
      toast.error(validation.message);
      return;
    }
    setSaving(true);
    try {
      const res = await updateBookingMutation.mutateAsync({
        bookingId: target.bookingId,
        body: {
          bookingDate: form.date,
          startHour: validation.startHour,
          endHour: validation.endHour,
          streamerNickname: form.nickname.trim() || undefined,
          status: form.status,
          ...(form.status === 'cancelled'
            ? { cancelReason: validation.trimmedCancelReason }
            : {}),
        },
      });
      const synced = await syncLiveBookingAttendance({
        bookingId: target.bookingId,
        gridType,
        attendanceStatus: form.attendanceStatus,
        attendanceReason: form.attendanceReason,
        originalReason: target.attendanceReason,
      });
      if (synced) notifyActionSuccess(res.message, '排班已保存', { id: 'schedule-edit' });
      setTarget(null);
      await refreshWeekly();
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return { target, ...form, ...setters, saving, open, close, save };
}
