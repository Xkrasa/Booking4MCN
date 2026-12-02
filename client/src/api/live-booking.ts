import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  CreateLiveBookingBody,
  CreateLiveBookingResponse,
  CreateBatchLiveBookingBody,
  CreateBatchLiveBookingResponse,
  LiveRoomItem,
  BookingSlotItem,
  MyLiveBookingItem,
  CancelLiveBookingResponse,
} from '@shared/live-booking';
import type { RoomAvailabilityResponse } from '@shared/room-availability';
import type {
  CreateCombinedBookingBody,
  CreateCombinedBookingResponse,
} from '@shared/combined-booking';

/** 直播间列表 */
export async function getLiveRooms(): Promise<{ items: LiveRoomItem[] }> {
  const res = await axiosForBackend.get('/api/live-rooms');
  return res.data;
}

/** 查询某日某房间时段状态 */
export async function getLiveBookings(
  date: string,
  roomId: string,
): Promise<{ items: BookingSlotItem[] }> {
  const res = await axiosForBackend.get('/api/live-bookings', {
    params: { date, roomId },
  });
  return res.data;
}

/** 按日期与时段列表反查可用直播间状态 */
export async function getRoomAvailability(
  date: string,
  hours: number[],
): Promise<RoomAvailabilityResponse> {
  const res = await axiosForBackend.get('/api/live-bookings/room-availability', {
    params: { date, hours: hours.join(',') },
  });
  return res.data;
}

/** 提交预约 */
export async function createLiveBooking(
  body: CreateLiveBookingBody,
): Promise<CreateLiveBookingResponse> {
  const res = await axiosForBackend.post('/api/live-bookings', body);
  return res.data;
}

/** 批量预约（多日期 + 同时段，冲突日期跳过） */
export async function createBatchLiveBooking(
  body: CreateBatchLiveBookingBody,
): Promise<CreateBatchLiveBookingResponse> {
  const res = await axiosForBackend.post('/api/live-bookings/batch', body);
  return res.data;
}

/** 直播 + 妆造原子联动预约（单一事务，任一失败整体回滚） */
export async function createCombinedBooking(
  body: CreateCombinedBookingBody,
): Promise<CreateCombinedBookingResponse> {
  const res = await axiosForBackend.post('/api/live-bookings/combined', body);
  return res.data;
}

/** 我的预约列表 */
export async function getMyLiveBookings(
  status: string,
): Promise<{ items: MyLiveBookingItem[] }> {
  const res = await axiosForBackend.get('/api/live-bookings/mine', {
    params: { status },
  });
  return res.data;
}

/** 取消预约（必填取消原因） */
export async function cancelLiveBooking(
  id: string,
  reason: string,
): Promise<CancelLiveBookingResponse> {
  const res = await axiosForBackend.patch(`/api/live-bookings/${id}/cancel`, {
    reason,
  });
  return res.data;
}

/** 外部数据源：当前登录运营名下的主播列表（keyword 用于全量权限的搜索模式） */
export async function getMyExternalStreamers(keyword?: string): Promise<{
  items: Array<{ nickname: string; sphId: string }>;
  operatorName: string;
  hasAllAccess: boolean;
}> {
  const params: Record<string, string> = {};
  if (keyword) params.keyword = keyword;
  const res = await axiosForBackend.get('/api/external-streamers', { params });
  return res.data;
}
