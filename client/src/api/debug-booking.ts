import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  AdminDebugSlotBoardResponse,
  AwaitingConfirmationResponse,
  BatchToggleDebugSlotsBody,
  BatchToggleDebugSlotsResponse,
  CancelDebugBookingBody,
  CancelDebugBookingResponse,
  CreateDebugBookingBody,
  CreateDebugBookingResponse,
  DebugBanActionResponse,
  DebugBanListResponse,
  DebugConfirmationBody,
  DebugConfirmationResponse,
  DebugMatchPreviewResponse,
  DebugFeedbackBody,
  DebugFeedbackGapsResponse,
  DebugFeedbackHoldResponse,
  DebugFeedbackResponse,
  DebugNewbieCheckResponse,
  DebugScheduleResponse,
  MyDebugBanResponse,
  MyDebugBookingsResponse,
  MyDebugScheduleResponse,
  ToggleDebugSlotBody,
  ToggleDebugSlotResponse,
} from '@shared/debug-booking';

/**
 * 调试预约前端 API（与页面同层，只做请求与出参收窄）。
 * 领域常量与文案一律取自 `@shared/debug-booking`，避免两处口径分叉。
 */

/** 某日档期视图：在岗调试师 × 9 档及其状态 */
export async function getDebugSchedule(
  date: string,
): Promise<DebugScheduleResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings', {
    params: { date },
  });
  return res.data as DebugScheduleResponse;
}

/** 调试师本人当日排班（只返回自己一行，不暴露同事预约） */
export async function getMyDebugSchedule(
  date: string,
): Promise<MyDebugScheduleResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings/my-schedule', {
    params: { date },
  });
  return res.data as MyDebugScheduleResponse;
}

/** 管理端：时段管控档期板（全量在职调试师 × 9 档） */
export async function getAdminDebugSlotBoard(
  date: string,
): Promise<AdminDebugSlotBoardResponse> {
  const res = await axiosForBackend.get('/api/admin/debug-slots', {
    params: { date },
  });
  return res.data as AdminDebugSlotBoardResponse;
}

/** 管理端：切换单个档位的开放状态（服务端按当日默认规则决定写加开还是写调休） */
export async function toggleDebugSlot(
  body: ToggleDebugSlotBody,
): Promise<ToggleDebugSlotResponse> {
  const res = await axiosForBackend.patch('/api/admin/debug-slots/toggle', body);
  return res.data as ToggleDebugSlotResponse;
}

/** 管理端：批量开放或关闭多个调试师档位 */
export async function batchToggleDebugSlots(
  body: BatchToggleDebugSlotsBody,
): Promise<BatchToggleDebugSlotsResponse> {
  const res = await axiosForBackend.post('/api/admin/debug-slots/batch-toggle', body);
  return res.data as BatchToggleDebugSlotsResponse;
}

/** 我的调试预约（按状态筛选） */
export async function getMyDebugBookings(
  status: string,
): Promise<MyDebugBookingsResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings/mine', {
    params: { status },
  });
  return res.data as MyDebugBookingsResponse;
}

/** 匹配预览（ADR-0022）：候选直播间 / 线上标识 / 撞档裁决，不再阻断提交 */
export async function checkDebugMatchPreview(input: {
  bookingDate: string;
  slotIndex: number;
  sphId?: string;
  nickname?: string;
  /** 选填：带上调试师才计算撞档裁决（能否挤占） */
  technicianId?: string;
}): Promise<DebugMatchPreviewResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings/match-preview', {
    params: input,
  });
  return res.data as DebugMatchPreviewResponse;
}

/** 新人判定预检：决定「新人主播」人群是否可选 */
export async function checkDebugNewbie(
  bookingDate: string,
  nickname: string,
): Promise<DebugNewbieCheckResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings/newbie-check', {
    params: { bookingDate, nickname },
  });
  return res.data as DebugNewbieCheckResponse;
}

/** 反馈挂起预检：名下是否有超 24 小时未上传反馈的档期 */
export async function getDebugFeedbackHold(): Promise<DebugFeedbackHoldResponse> {
  const res = await axiosForBackend.get('/api/debug-bookings/feedback-hold');
  return res.data as DebugFeedbackHoldResponse;
}

/** 我的封禁记录与累计爽约进度 */
export async function getMyDebugBans(): Promise<MyDebugBanResponse> {
  const res = await axiosForBackend.get('/api/debug-bans/mine');
  return res.data as MyDebugBanResponse;
}

/** 提交封禁申诉 */
export async function submitDebugBanAppeal(
  id: string,
  reason: string,
): Promise<{ message: string }> {
  const res = await axiosForBackend.post(`/api/debug-bans/${id}/appeal`, {
    reason,
  });
  return res.data as { message: string };
}

/** 创建调试预约（每次提交只对应一个场次） */
export async function createDebugBooking(
  body: CreateDebugBookingBody,
): Promise<CreateDebugBookingResponse> {
  const res = await axiosForBackend.post('/api/debug-bookings', body);
  return res.data as CreateDebugBookingResponse;
}

/** 取消调试预约（原因必填；档期开始后运营不可取消） */
export async function cancelDebugBooking(
  id: string,
  reason: string,
): Promise<CancelDebugBookingResponse> {
  const body: CancelDebugBookingBody = { reason };
  const res = await axiosForBackend.patch(
    `/api/debug-bookings/${id}/cancel`,
    body,
  );
  return res.data as CancelDebugBookingResponse;
}

/** 上传调试反馈（照片与评价必填，建议选填；超 24 小时仍可补传） */
export async function submitDebugFeedback(
  id: string,
  body: DebugFeedbackBody,
): Promise<DebugFeedbackResponse> {
  const res = await axiosForBackend.patch(
    `/api/debug-bookings/${id}/feedback`,
    body,
  );
  return res.data as DebugFeedbackResponse;
}

/** 调试确认（调试师本人；管理员可补录） */
export async function confirmDebugBooking(
  id: string,
  body: DebugConfirmationBody,
): Promise<DebugConfirmationResponse> {
  const res = await axiosForBackend.patch(
    `/api/debug-bookings/${id}/confirm`,
    body,
  );
  return res.data as DebugConfirmationResponse;
}

/** 管理端：待确认列表 */
export async function listAwaitingConfirmation(): Promise<AwaitingConfirmationResponse> {
  const res = await axiosForBackend.get(
    '/api/admin/debug-bookings/awaiting-confirmation',
  );
  return res.data as AwaitingConfirmationResponse;
}

/** 管理端：封禁记录列表 */
export async function listDebugBans(): Promise<DebugBanListResponse> {
  const res = await axiosForBackend.get('/api/admin/debug-bans');
  return res.data as DebugBanListResponse;
}

/** 管理端：反馈缺失清单（已调试但超 24 小时未上传反馈） */
export async function listDebugFeedbackGaps(): Promise<DebugFeedbackGapsResponse> {
  const res = await axiosForBackend.get('/api/admin/debug-bookings/feedback-gaps');
  return res.data as DebugFeedbackGapsResponse;
}

/** 管理端：解除封禁（永久档的唯一出口） */
export async function liftDebugBan(
  id: string,
  reason: string,
): Promise<DebugBanActionResponse> {
  const res = await axiosForBackend.patch(`/api/admin/debug-bans/${id}/lift`, {
    reason,
  });
  return res.data as DebugBanActionResponse;
}

/** 管理端：裁定申诉（通过则解除对应封禁，驳回则维持） */
export async function resolveDebugBanAppeal(
  id: string,
  approved: boolean,
  reason?: string,
): Promise<DebugBanActionResponse> {
  const res = await axiosForBackend.patch(`/api/admin/debug-bans/${id}/appeal`, {
    approved,
    reason,
  });
  return res.data as DebugBanActionResponse;
}

export type {
  CancelDebugBookingBody,
  CreateDebugBookingBody,
  DebugConfirmationBody,
  DebugFeedbackBody,
};
