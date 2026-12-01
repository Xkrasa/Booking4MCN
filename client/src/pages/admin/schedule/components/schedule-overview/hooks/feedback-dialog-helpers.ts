import { updateMakeupEffect } from '@/api/makeup-booking';
import { updateLiveAttendance } from '@/api/live-attendance';
import type { ScheduleCell } from '@shared/admin-schedule';

export function deriveInitialFeedbackAttendance(
  cell: ScheduleCell,
): ScheduleCell['attendanceStatus'] {
  if (cell.attendanceStatus) return cell.attendanceStatus;
  if (cell.streamerStatus === 'breach') return 'absent';
  if (cell.streamerStatus === 'late') return 'late';
  if (cell.streamerStatus === 'normal') return 'on_time';
  return undefined;
}

export function buildMakeupFeedbackPayload(params: {
  isAdmin: boolean;
  isMakeupArtistUser: boolean;
  makeupImage?: string;
  onscreenImage?: string;
  attendanceStatus?: ScheduleCell['attendanceStatus'];
}): Parameters<typeof updateMakeupEffect>[1] {
  const payload: Parameters<typeof updateMakeupEffect>[1] = {};
  if (params.isAdmin) {
    if (params.makeupImage !== undefined) payload.makeupEffectImage = params.makeupImage;
    if (params.onscreenImage !== undefined) payload.onscreenImage = params.onscreenImage;
    if (params.attendanceStatus) {
      payload.attendanceStatus = params.attendanceStatus as 'on_time' | 'late' | 'absent';
    }
    return payload;
  }
  if (params.isMakeupArtistUser) {
    if (params.makeupImage !== undefined) payload.makeupEffectImage = params.makeupImage;
    if (params.attendanceStatus) {
      payload.attendanceStatus = params.attendanceStatus as 'on_time' | 'late' | 'absent';
    }
    return payload;
  }
  payload.onscreenImage = params.onscreenImage;
  return payload;
}

export async function submitScheduleFeedback(params: {
  type: 'streamer' | 'makeup' | 'debug';
  bookingId: string;
  isAdmin: boolean;
  isMakeupArtistUser: boolean;
  makeupImage?: string;
  onscreenImage?: string;
  attendanceStatus?: ScheduleCell['attendanceStatus'];
}): Promise<{ kind: 'success' | 'info'; message: string }> {
  if (params.type === 'makeup') {
    const payload = buildMakeupFeedbackPayload(params);
    await updateMakeupEffect(params.bookingId, payload);
    return { kind: 'success', message: '妆造反馈保存成功' };
  }
  if (params.attendanceStatus) {
    await updateLiveAttendance(params.bookingId, {
      verdict: params.attendanceStatus as 'on_time' | 'late' | 'breach' | 'absent',
    });
    return { kind: 'success', message: '直播排班考勤已成功更新' };
  }
  return { kind: 'info', message: '未变更考勤状态' };
}
