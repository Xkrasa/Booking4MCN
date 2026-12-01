import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  MakeupAttendanceItem,
  MakeupStreamerLedgerResponse,
  RecordMakeupAttendanceBody,
  RecordMakeupAttendanceResponse,
} from '@shared/makeup-booking';
import type {
  AttendanceWaiverRequest,
  AttendanceWaiverResponse,
} from '@shared/ban-waiver';

/** 某日已确认妆造预约 + 考勤录入情况（管理员） */
export async function getMakeupAttendance(
  date: string,
): Promise<MakeupAttendanceItem[]> {
  const res = await axiosForBackend.get('/api/admin/makeup-attendance', {
    params: { date },
  });
  return res.data as MakeupAttendanceItem[];
}

/** 录入妆造师实际到岗时间并判定（管理员）；可同步标注人工原因（#15，选填） */
export async function recordMakeupAttendance(
  body: RecordMakeupAttendanceBody,
): Promise<RecordMakeupAttendanceResponse> {
  const res = await axiosForBackend.post('/api/admin/makeup-attendance', body);
  return res.data as RecordMakeupAttendanceResponse;
}

/** 妆造域主播履约台账（按昵称 / SphID 查询全部迟到/违约场次及当前封禁状态） */
export async function getMakeupStreamerLedger(
  keyword: string,
): Promise<MakeupStreamerLedgerResponse> {
  const res = await axiosForBackend.get('/api/admin/makeup-attendance/streamer-ledger', {
    params: { keyword },
  });
  return res.data as MakeupStreamerLedgerResponse;
}

/** 单场违约豁免（#5）：该场不计入封禁累计、记录保留；折算分低于门槛时封禁自动解除（管理员） */
export async function waiveMakeupAttendance(
  body: AttendanceWaiverRequest,
): Promise<AttendanceWaiverResponse> {
  const res = await axiosForBackend.post('/api/admin/makeup-attendance/waive', body);
  return res.data as AttendanceWaiverResponse;
}
