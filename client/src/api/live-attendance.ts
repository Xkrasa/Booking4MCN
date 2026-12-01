import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  AttendanceCheckResponse,
  LiveAttendanceListResponse,
  LiveBannedStreamerItem,
  LiveAttendanceUpdateRequest,
  StreamerLedgerResponse,
} from '@shared/live-attendance';
import type {
  AttendanceWaiverRequest,
  AttendanceWaiverResponse,
} from '@shared/ban-waiver';

/** 查询指定日期（默认昨天·北京时间）已确认直播预约及当前考勤判定列表 */
export async function getLiveAttendanceList(
  date?: string,
): Promise<LiveAttendanceListResponse> {
  const params: Record<string, string> = {};
  if (date) params.date = date;
  const response = await axiosForBackend.get('/api/live-attendance/list', {
    params,
  });
  return response.data;
}

/** 自动判定指定日期（默认昨天·北京时间）直播预约考勤 */
export async function getAttendanceCheck(
  date?: string,
): Promise<AttendanceCheckResponse> {
  const params: Record<string, string> = {};
  if (date) params.date = date;
  const response = await axiosForBackend.get('/api/live-attendance/check', {
    params,
  });
  return response.data;
}

/** 管理员修改直播间单次排班考勤结果 */
export async function updateLiveAttendance(
  bookingId: string,
  payload: LiveAttendanceUpdateRequest,
): Promise<{ success: boolean; message: string; verdict: string }> {
  const response = await axiosForBackend.patch(
    `/api/live-attendance/${bookingId}`,
    payload,
  );
  return response.data;
}

/** 获取当前处于封禁状态的主播列表（自然月阶梯封禁 + 手动永久封禁） */
export async function getLiveBannedStreamers(): Promise<{
  items: LiveBannedStreamerItem[];
}> {
  const response = await axiosForBackend.get(
    '/api/live-attendance/banned-streamers',
  );
  return response.data;
}

/** 管理员获取封禁明细（月阶梯封禁项携带触发月违规场次 violations） */
export async function getLiveBannedStreamersDetail(): Promise<{
  items: LiveBannedStreamerItem[];
}> {
  const response = await axiosForBackend.get(
    '/api/live-attendance/banned-streamers/detail',
  );
  return response.data;
}

/**
 * 主播履约台账（管理端）：按昵称 / SphID 查该主播全部违约与迟到场次
 * （含已豁免场次，记录永久保留）+ 按月折算 + 当前封禁状态。
 * 不受封禁状态影响——封禁到期或派生消失后仍可查历史场次并逐场豁免。
 */
export async function getStreamerLedger(
  keyword: string,
): Promise<StreamerLedgerResponse> {
  const response = await axiosForBackend.get(
    '/api/live-attendance/streamer-ledger',
    { params: { keyword } },
  );
  return response.data;
}

/** 管理员解除主播某触发月的阶梯封禁（违约记录保留，同一次触发不再生效；可选填解除原因） */
export async function unbanMonthlyStreamer(payload: {
  sphId?: string;
  nickname?: string;
  month: string;
  banDays: number;
  /** 管理员填写的解除原因（#5，选填） */
  reason?: string;
}): Promise<{ success: boolean; message: string }> {
  const response = await axiosForBackend.post(
    '/api/live-attendance/unban-monthly',
    payload,
  );
  return response.data;
}

/** 单场违约豁免（#5）：该场不计入月阶梯折算、记录保留；不达阈值时封禁自动解除（管理员） */
export async function waiveLiveAttendance(
  body: AttendanceWaiverRequest,
): Promise<AttendanceWaiverResponse> {
  const response = await axiosForBackend.post('/api/live-attendance/waive', body);
  return response.data;
}

/** 管理员手动永久封禁主播 */
export async function manualBanStreamer(payload: {
  sphId?: string;
  nickname?: string;
  reason?: string;
}): Promise<{ success: boolean; message: string }> {
  const response = await axiosForBackend.post(
    '/api/live-attendance/manual-ban',
    payload,
  );
  return response.data;
}

/** 管理员解除手动封禁 */
export async function unbanManualStreamer(
  id: string,
): Promise<{ success: boolean; message: string }> {
  const response = await axiosForBackend.delete(
    `/api/live-attendance/manual-ban/${id}`,
  );
  return response.data;
}

