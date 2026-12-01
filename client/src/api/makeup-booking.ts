import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  CreateMakeupBookingBody,
  CreateMakeupBookingResponse,
  MakeupBookingSlotItem,
  MyMakeupBookingItem,
  MakeupRoomItem,
  StreamerOption,
  CancelMakeupBookingResponse,
  UpdateMakeupEffectBody,
  UpdateMakeupEffectResponse,
  MakeupBanListResponse,
} from '@shared/makeup-booking';

/** 化妆间列表 */
export async function getMakeupRooms(): Promise<{ items: MakeupRoomItem[] }> {
  const res = await axiosForBackend.get('/api/makeup-rooms');
  return res.data as { items: MakeupRoomItem[] };
}

/** 某日某化妆间档位状态 */
export async function getMakeupBookings(
  date: string,
  roomId: string,
): Promise<{ items: MakeupBookingSlotItem[] }> {
  const res = await axiosForBackend.get('/api/makeup-bookings', {
    params: { date, roomId },
  });
  return res.data as { items: MakeupBookingSlotItem[] };
}

/** 提交预约 */
export async function createMakeupBooking(
  body: CreateMakeupBookingBody,
): Promise<CreateMakeupBookingResponse> {
  const res = await axiosForBackend.post('/api/makeup-bookings', body);
  return res.data as CreateMakeupBookingResponse;
}

/** 我的预约列表 */
export async function getMyMakeupBookings(
  status: string,
): Promise<{ items: MyMakeupBookingItem[] }> {
  const res = await axiosForBackend.get('/api/makeup-bookings/mine', {
    params: { status },
  });
  return res.data as { items: MyMakeupBookingItem[] };
}

/** 取消预约（必填取消原因） */
export async function cancelMakeupBooking(
  id: string,
  reason: string,
): Promise<CancelMakeupBookingResponse> {
  const res = await axiosForBackend.patch(
    `/api/makeup-bookings/${id}/cancel`,
    { reason },
  );
  return res.data as CancelMakeupBookingResponse;
}

/** 主播列表（按综合评分降序，用于关联主播下拉，支持关键词搜索） */
export async function getStreamerOptions(
  keyword?: string,
): Promise<{ items: StreamerOption[] }> {
  const params: Record<string, string> = {};
  if (keyword) params.keyword = keyword;
  const res = await axiosForBackend.get('/api/streamers', { params });
  return res.data as { items: StreamerOption[] };
}

/** 新人试妆预检：当日该昵称有哪些试播排班（trialStartHours = 全部场次开播小时，升序） */
export async function checkMakeupTrialBooking(
  bookingDate: string,
  nickname: string,
): Promise<{ hasTrial: boolean; trialStartHours: number[]; message: string }> {
  const res = await axiosForBackend.get('/api/makeup-bookings/trial-check', {
    params: { bookingDate, nickname },
  });
  return res.data as {
    hasTrial: boolean;
    trialStartHours: number[];
    message: string;
  };
}

/** 主播妆造预检：当日该主播有哪些直播排班（liveStartHours = 全部场次开播小时，升序） */
export async function checkMakeupLiveBooking(
  bookingDate: string,
  sphId: string,
  nickname: string,
): Promise<{
  hasLive: boolean;
  liveStartHours: number[];
  message: string;
}> {
  const res = await axiosForBackend.get('/api/makeup-bookings/live-check', {
    params: { bookingDate, sphId, nickname },
  });
  return res.data as {
    hasLive: boolean;
    liveStartHours: number[];
    message: string;
  };
}

/** 主播妆造封禁列表（仅管理员） */
export async function listMakeupBans(): Promise<MakeupBanListResponse> {
  const res = await axiosForBackend.get('/api/admin/makeup-bans');
  return res.data as MakeupBanListResponse;
}

/** 解除主播妆造封禁（仅管理员；可附解除原因 #5） */
export async function unbanMakeup(
  id: string,
  reason?: string,
): Promise<{ success: boolean; message: string }> {
  const res = await axiosForBackend.delete(`/api/admin/makeup-bans/${id}`, {
    params: reason ? { reason } : {},
  });
  return res.data as { success: boolean; message: string };
}

/** 更新上镜效果与考勤状态 */
export async function updateMakeupEffect(
  id: string,
  body: UpdateMakeupEffectBody,
): Promise<UpdateMakeupEffectResponse> {
  const res = await axiosForBackend.patch(`/api/makeup-bookings/${id}/effect`, body);
  return res.data as UpdateMakeupEffectResponse;
}
