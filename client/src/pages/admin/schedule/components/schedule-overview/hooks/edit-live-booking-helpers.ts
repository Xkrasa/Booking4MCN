import type { Dispatch, SetStateAction } from 'react';
import type { Dayjs } from 'dayjs';
import { toast } from 'sonner';
import { logger } from '@/lib/logger';
import { updateLiveAttendance } from '@/api/live-attendance';
import type { ScheduleCell, ScheduleResponse } from '@shared/admin-schedule';

export interface EditLiveBookingFormState {
  date: string;
  start: string;
  end: string;
  nickname: string;
  status: string;
  cancelReason: string;
  attendanceStatus: string;
  attendanceReason: string;
}

export const EMPTY_EDIT_BOOKING_FORM: EditLiveBookingFormState = {
  date: '',
  start: '',
  end: '',
  nickname: '',
  status: 'confirmed',
  cancelReason: '',
  attendanceStatus: 'default',
  attendanceReason: '',
};

export function makeEditFormSetters(
  setForm: Dispatch<SetStateAction<EditLiveBookingFormState>>,
) {
  const setField =
    <K extends keyof EditLiveBookingFormState>(key: K) =>
    (value: EditLiveBookingFormState[K]) =>
      setForm((prev) => ({ ...prev, [key]: value }));
  return {
    setDate: setField('date'),
    setStart: setField('start'),
    setEnd: setField('end'),
    setNickname: setField('nickname'),
    setStatus: setField('status'),
    setCancelReason: setField('cancelReason'),
    setAttendanceStatus: setField('attendanceStatus'),
    setAttendanceReason: setField('attendanceReason'),
  };
}

export function deriveEditBookingInitialState(
  cell: ScheduleCell,
  weekDays: Dayjs[],
  dailySchedule: Record<string, ScheduleResponse>,
  selectedRoomId: string | null,
  fallbackDate?: string,
): EditLiveBookingFormState {
  const date =
    weekDays
      .find((d) =>
        dailySchedule[d.format('YYYY-MM-DD')]?.timeSlots?.find((s) =>
          s?.bookings?.find(
            (b) =>
              b?.bookingId === cell.bookingId &&
              (!selectedRoomId || b.roomId === selectedRoomId || b.roomId === cell.roomId),
          ),
        ),
      )
      ?.format('YYYY-MM-DD') ??
    fallbackDate ??
    '';
  const attendanceStatus =
    cell.streamerStatus === 'breach'
      ? 'breach'
      : cell.streamerStatus === 'late'
        ? 'late'
        : cell.streamerStatus === 'normal'
          ? 'on_time'
          : 'default';

  return {
    date,
    start: String(cell.startHour ?? 0),
    end: String(cell.endHour ?? 1),
    nickname: cell.streamerNickname ?? '',
    status: cell.status === 'pending_approval' ? 'pending_approval' : 'confirmed',
    cancelReason: '',
    attendanceStatus,
    attendanceReason: cell.attendanceReason ?? '',
  };
}

export type ValidatedLiveBookingEdit =
  | {
      valid: true;
      startHour: number;
      endHour: number;
      trimmedCancelReason: string;
    }
  | { valid: false; message: string };

export function validateLiveBookingEditInput(input: {
  date: string;
  start: string;
  end: string;
  status: string;
  cancelReason: string;
}): ValidatedLiveBookingEdit {
  const startHour = Number(input.start);
  const endHour = Number(input.end);
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    startHour > 23 ||
    endHour < 1 ||
    endHour > 24
  ) {
    return {
      valid: false,
      message: '开始需 0-23、结束需 1-24 整点（24 表示当天 24 点收播）',
    };
  }
  if (!input.date) {
    return { valid: false, message: '缺少排班日期' };
  }
  const trimmedCancelReason = input.cancelReason.trim();
  if (input.status === 'cancelled' && !trimmedCancelReason) {
    return { valid: false, message: '经改时段取消预约必须填写取消原因' };
  }
  return { valid: true, startHour, endHour, trimmedCancelReason };
}

/** 同步直播考勤改判与人工原因（#15）；返回 false 表示主排班已保存但考勤同步部分失败 */
export async function syncLiveBookingAttendance(input: {
  bookingId: string;
  gridType: 'streamer' | 'makeup';
  attendanceStatus: string;
  attendanceReason: string;
  originalReason?: string | null;
}): Promise<boolean> {
  const attendanceChanged =
    Boolean(input.attendanceStatus) && input.attendanceStatus !== 'default';
  const nextReason = input.attendanceReason.trim();
  const reasonChanged = nextReason !== (input.originalReason ?? '').trim();
  if (input.gridType !== 'streamer' || (!attendanceChanged && !reasonChanged)) {
    return true;
  }
  try {
    await updateLiveAttendance(input.bookingId, {
      verdict: attendanceChanged
        ? (input.attendanceStatus as 'on_time' | 'late' | 'breach' | 'absent')
        : undefined,
      reason: reasonChanged ? nextReason || null : undefined,
    });
    return true;
  } catch (attError) {
    logger.warn('同步更新考勤状态警告', attError);
    toast.error('排班已保存，但考勤纠偏同步失败，请到考勤页重新录入');
    return false;
  }
}
