import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  CancelLogDateBy,
  CancelLogDomainFilter,
  ScheduleResponse,
  ScheduleRoomsResponse,
  PendingApprovalItem,
  SyncInfoResponse,
  CancelLogListResponse,
  StreamerSearchItem,
  WeeklyScheduleRangeResponse,
} from '@shared/admin-schedule';
import type { ConflictLog, ApprovalAction } from '@shared/api.interface';
import type { BanLiftRecordListResponse } from '@shared/ban-waiver';

/**
 * 排班查询不向 axios 透传 AbortSignal：平台 axios 拦截器会把主动取消记成 ERROR 日志
 * （"Network request failed ... ERR_CANCELED"），而取消并不减少服务端开销（查询照跑），
 * 收益只是少传一次响应。切周/切房间时由 React Query 自行丢弃在途结果，正确性不变。
 */
export async function getSchedule(
  date: string,
  type: 'streamer' | 'makeup',
  roomIds?: string[],
): Promise<ScheduleResponse> {
  const params: Record<string, string> = { date, type };
  if (roomIds && roomIds.length > 0) params.roomIds = roomIds.join(',');
  const res = await axiosForBackend.get('/api/admin/schedule', { params });
  return res.data;
}

/** 周范围排班：1 个请求覆盖 7 天格子 + 维保，替代逐日扇出 */
export async function getWeeklyScheduleRange(
  startDate: string,
  type: 'streamer' | 'makeup',
  roomIds?: string[],
): Promise<WeeklyScheduleRangeResponse> {
  const params: Record<string, string> = { startDate, type };
  if (roomIds && roomIds.length > 0) params.roomIds = roomIds.join(',');
  const res = await axiosForBackend.get('/api/admin/schedule/weekly-range', {
    params,
  });
  return res.data;
}

/** 房间下拉：默认取启用中房间；传 weekStart 时额外并入该周有记录的已停用房 */
export async function getScheduleRooms(
  type: 'streamer' | 'makeup',
  weekStart?: string,
): Promise<ScheduleRoomsResponse> {
  const params: Record<string, string> = { type };
  if (weekStart) params.weekStart = weekStart;
  const res = await axiosForBackend.get('/api/admin/schedule/rooms', {
    params,
  });
  return res.data;
}

export async function getStreamerSearch(
  weekStart: string,
  keyword: string,
): Promise<StreamerSearchItem[]> {
  const res = await axiosForBackend.get('/api/admin/schedule/streamer-search', {
    params: { weekStart, keyword },
  });
  return res.data;
}

export async function getConflicts(
  page: number,
  pageSize: number,
): Promise<{ items: ConflictLog[]; total: number }> {
  const res = await axiosForBackend.get('/api/admin/conflicts', {
    params: { page, pageSize },
  });
  return res.data;
}

export async function getPendingApprovals(): Promise<{
  items: PendingApprovalItem[];
}> {
  const res = await axiosForBackend.get('/api/admin/pending-approvals');
  return res.data;
}

export async function approveBooking(
  id: string,
  action: ApprovalAction,
  reason?: string,
): Promise<{ success: boolean; message: string }> {
  const body: { action: ApprovalAction; reason?: string } = { action };
  if (reason) body.reason = reason;
  const res = await axiosForBackend.patch(`/api/admin/approvals/${id}`, body);
  return res.data;
}

export async function getSyncInfo(): Promise<SyncInfoResponse> {
  const res = await axiosForBackend.get('/api/admin/sync-info');
  return res.data;
}

/** 管理员查询取消记录（默认近 7 天，分页；支持域与时间维度筛选） */
export async function getCancelLogs(params: {
  startDate: string;
  endDate: string;
  page: number;
  pageSize: number;
  domain?: CancelLogDomainFilter;
  dateBy?: CancelLogDateBy;
}): Promise<CancelLogListResponse> {
  const res = await axiosForBackend.get('/api/admin/cancel-logs', {
    params,
  });
  return res.data;
}

/** 解封与豁免记录（整人解封的原因 + 单场豁免的原因与聊天图；#5 留痕展示） */
export async function getBanLiftRecords(
  domain?: 'live' | 'makeup',
): Promise<BanLiftRecordListResponse> {
  const res = await axiosForBackend.get('/api/admin/ban-lift-records', {
    params: domain ? { domain } : {},
  });
  return res.data;
}

/** 管理员强制修改排班（仅管理员） */
export async function updateAdminBooking(
  bookingId: string,
  body: {
    roomId?: string;
    bookingDate?: string;
    startHour?: number;
    endHour?: number;
    streamerNickname?: string;
    streamerSphId?: string;
    operatorName?: string;
    bookingType?: 'streamer' | 'trial' | 'debug';
    status?: string;
    /** 经改时段取消预约必填（服务端校验；编辑弹窗选「已取消」时提交） */
    cancelReason?: string;
  },
): Promise<{ success: boolean; message: string }> {
  const res = await axiosForBackend.patch(`/api/admin/schedule/${bookingId}`, body);
  return res.data;
}

/** 管理员强制删除排班（仅管理员） */
export async function deleteAdminBooking(
  bookingId: string,
): Promise<{ success: boolean; message: string }> {
  const res = await axiosForBackend.delete(`/api/admin/schedule/${bookingId}`);
  return res.data;
}

/** 管理员强制删除化妆预约（无已过/状态前置，仅管理员） */
export async function forceDeleteAdminMakeupBooking(
  bookingId: string,
  reason?: string,
): Promise<{ success: boolean; message: string }> {
  const query = reason?.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : '';
  const res = await axiosForBackend.delete(
    `/api/admin/makeup-bookings/${bookingId}${query}`,
  );
  return res.data;
}
