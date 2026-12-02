import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  cancelLiveBooking,
  createBatchLiveBooking,
  createCombinedBooking,
  getLiveRooms,
  getMyLiveBookings,
  getRoomAvailability,
} from '@/api/live-booking';
import {
  cancelMakeupBooking,
  createMakeupBooking,
  getMakeupBookings,
  getMakeupRooms,
  getMyMakeupBookings,
  updateMakeupEffect,
} from '@/api/makeup-booking';
import {
  cancelDebugBooking,
  checkDebugMatchPreview,
  checkDebugNewbie,
  confirmDebugBooking,
  createDebugBooking,
  getAdminDebugSlotBoard,
  getDebugFeedbackHold,
  getDebugSchedule,
  getMyDebugBans,
  getMyDebugBookings,
  getMyDebugSchedule,
  liftDebugBan,
  listAwaitingConfirmation,
  listDebugBans,
  listDebugFeedbackGaps,
  resolveDebugBanAppeal,
  submitDebugBanAppeal,
  submitDebugFeedback,
  batchToggleDebugSlots,
  toggleDebugSlot,
} from '@/api/debug-booking';
import {
  batchToggleRoomMaintenance,
  createRoomMaintenance,
  deleteRoomMaintenance,
  finishRoomMaintenance,
  listRoomMaintenances,
} from '@/api/room-maintenance';
import { getMaintenanceBlocks } from '@/api/room-maintenance';
import {
  deleteAdminBooking,
  getScheduleRooms,
  getWeeklyScheduleRange,
  updateAdminBooking,
} from '@/api/admin-schedule';
import type {
  CreateBatchLiveBookingResponse,
  CreateBatchLiveBookingBody,
} from '@shared/live-booking';
import type {
  CreateCombinedBookingBody,
  CreateCombinedBookingResponse,
} from '@shared/combined-booking';
import type {
  BatchToggleDebugSlotsBody,
  CreateDebugBookingBody,
  DebugConfirmationBody,
  DebugFeedbackBody,
} from '@shared/debug-booking';
import type {
  CreateMakeupBookingBody,
  UpdateMakeupEffectBody,
} from '@shared/makeup-booking';
import type {
  BatchToggleMaintenanceBody,
  CreateRoomMaintenanceBody,
} from '@shared/room-maintenance';

export type ScheduleQueryState = 'loading' | 'ready' | 'unknown';



export const liveBookingKeys = {
  all: ['live-booking'] as const,
  rooms: () => [...liveBookingKeys.all, 'rooms'] as const,
  availability: (date: string, hoursKey: string) =>
    [...liveBookingKeys.all, 'availability', { date, hoursKey }] as const,
  mine: (status: string) => [...liveBookingKeys.all, 'mine', { status }] as const,
};

export const makeupBookingKeys = {
  all: ['makeup-booking'] as const,
  rooms: () => [...makeupBookingKeys.all, 'rooms'] as const,
  slots: (date: string, roomId: string) =>
    [...makeupBookingKeys.all, 'slots', { date, roomId }] as const,
  mine: (status: string) => [...makeupBookingKeys.all, 'mine', { status }] as const,
};

export const roomMaintenanceKeys = {
  all: ['room-maintenance'] as const,
  blocks: (date: string) => [...roomMaintenanceKeys.all, 'blocks', { date }] as const,
};

export const adminScheduleKeys = {
  all: ['admin-schedule'] as const,
  /** 房间下拉（默认只含启用中房间；传入 weekStart 时含历史周有记录的停用房） */
  rooms: (type: 'streamer' | 'makeup', weekStart?: string) =>
    [...adminScheduleKeys.all, 'rooms', { type, weekStart: weekStart ?? '' }] as const,
  weekly: (
    weekStart: string,
    type: 'streamer' | 'makeup' | 'debug',
    roomId: string | null,
  ) => [...adminScheduleKeys.all, 'weekly', { weekStart, type, roomId }] as const,
};

export function useLiveRooms(enabled = true) {
  return useQuery({
    queryKey: liveBookingKeys.rooms(),
    queryFn: async () => {
      const response = await getLiveRooms();
      return response.items;
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useRoomAvailability(
  date: string,
  hours: readonly number[],
  enabled = true,
) {
  const sortedHours = [...new Set(hours)].sort((a, b) => a - b);
  const hoursKey = sortedHours.join(',');
  return useQuery({
    queryKey: liveBookingKeys.availability(date, hoursKey),
    queryFn: () => getRoomAvailability(date, sortedHours),
    enabled: enabled && Boolean(date) && sortedHours.length > 0,
    staleTime: 15 * 1000,
  });
}

export function useMakeupRooms() {
  return useQuery({
    queryKey: makeupBookingKeys.rooms(),
    queryFn: async () => {
      const response = await getMakeupRooms();
      return response.items;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useMakeupBookings(date: string, roomId: string) {
  return useQuery({
    queryKey: makeupBookingKeys.slots(date, roomId),
    queryFn: async () => {
      const response = await getMakeupBookings(date, roomId);
      return response.items;
    },
    enabled: Boolean(date && roomId),
    staleTime: 30 * 1000,
  });
}

export function useCreateMakeupBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: CreateMakeupBookingBody) => createMakeupBooking(body),
    onSuccess: async (_result, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: makeupBookingKeys.all }),
        queryClient.invalidateQueries({
          queryKey: roomMaintenanceKeys.blocks(variables.bookingDate),
        }),
      ]);
    },
  });
}

export function useCreateLiveBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    // 联动与批量接口返回结构不同，这里保留联合返回类型供调用方分支处理。
    mutationFn: (
      body: CreateBatchLiveBookingBody | CreateCombinedBookingBody,
    ): Promise<CreateBatchLiveBookingResponse | CreateCombinedBookingResponse> =>
      'bookingDates' in body ? createBatchLiveBooking(body) : createCombinedBooking(body),
    onSuccess: async (_result, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: liveBookingKeys.all }),
        queryClient.invalidateQueries({ queryKey: makeupBookingKeys.all }),
        queryClient.invalidateQueries({
          queryKey: roomMaintenanceKeys.blocks(
            'bookingDate' in variables ? variables.bookingDate : variables.bookingDates[0],
          ),
        }),
      ]);
    },
  });
}

export function useMyLiveBookings(status: string) {
  return useQuery({
    queryKey: liveBookingKeys.mine(status),
    queryFn: async () => {
      const response = await getMyLiveBookings(status);
      return response.items;
    },
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

export function useCancelLiveBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      cancelLiveBooking(id, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: liveBookingKeys.all });
    },
  });
}

export function useMyMakeupBookings(status: string) {
  return useQuery({
    queryKey: makeupBookingKeys.mine(status),
    queryFn: async () => {
      const response = await getMyMakeupBookings(status);
      return response.items;
    },
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

export function useCancelMakeupBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      cancelMakeupBooking(id, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: makeupBookingKeys.all });
    },
  });
}

export function useUpdateMakeupEffect() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateMakeupEffectBody }) =>
      updateMakeupEffect(id, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: makeupBookingKeys.all });
    },
  });
}

/**
 * 排班总览的房间下拉。
 *
 * 取代此前的"用完整单日排班探测房间集合"：那次探测实际会跑完整条日流水线
 * （全房间预约 + 日流水 + 实播时长 + 运营组），而页面只消费 `rooms`。
 * 房间很少变动，不做轮询；窗口聚焦时按 staleTime 自然刷新。
 */
export function useScheduleRooms(
  type: 'streamer' | 'makeup',
  enabled = true,
  weekStart?: string,
) {
  return useQuery({
    queryKey: adminScheduleKeys.rooms(type, weekStart),
    queryFn: () => getScheduleRooms(type, weekStart),
    enabled,
    staleTime: 60 * 1000,
  });
}

/**
 * 周范围排班（含维保）：单个请求替代逐日扇出（7 单日 + 7 维保）。
 * 切周/切房间时取消在途请求；失败时整周共事一个重试入口（onRetryDay）。
 */
export function useWeeklySchedule(
  weekStart: string,
  weekDates: string[],
  type: 'streamer' | 'makeup' | 'debug',
  roomId: string | null,
  enabled = true,
) {
  const query = useQuery({
    queryKey: adminScheduleKeys.weekly(weekStart, type, roomId),
    // 切周/切房间时由 React Query 丢弃在途结果：避免迟到的旧响应覆盖新视图
    queryFn: () =>
      getWeeklyScheduleRange(
        weekStart,
        type === 'debug' ? 'streamer' : type,
        roomId ? [roomId] : undefined,
      ),
    enabled: enabled && Boolean(roomId) && type !== 'debug',
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
    // 周请求是最重的一条（服务端一次主库读 + 一次数仓聚合）：已经在轮询，
    // 窗口获得焦点时不必再叠加一次；否则切回标签页会有两发同时跑。
    refetchOnWindowFocus: false,
  });

  // 单请求后各日共事同一状态；逐日期成功/失败分化已由周请求整体承担
  const state: ScheduleQueryState = query.isLoading
    ? 'loading'
    : query.isError
      ? 'unknown'
      : 'ready';
  const dailyStatusByDate = Object.fromEntries(
    weekDates.map((d) => [d, state]),
  ) as Record<string, ScheduleQueryState>;

  return {
    dailySchedule: query.data?.dailySchedule ?? {},
    dailyStatusByDate,
    maintenanceByDate: query.data?.maintenanceByDate ?? {},
    maintenanceStatusByDate: dailyStatusByDate,
    /** HTTP 200 下的维度降级：请求失败走 isError 整周处理 */
    degradedMetrics: query.data?.degraded.metrics ?? false,
    degradedMaintenance: query.data?.degraded.maintenance ?? false,
    isLoading: query.isLoading,
    error: query.isError
      ? (query.error ?? new Error('整周排班加载失败'))
      : null,
  };
}

/**
 * 单日维保块（时段管控面板按日查看）。
 * 周视图的维保已并入周范围排班响应；此 hook 服务单日管控视图。
 */
export function useMaintenanceBlocks(date: string, enabled = true) {
  return useQuery({
    queryKey: roomMaintenanceKeys.blocks(date),
    queryFn: async () => (await getMaintenanceBlocks(date)).items,
    enabled: enabled && Boolean(date),
    staleTime: 30 * 1000,
  });
}

export function useUpdateAdminBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      bookingId,
      body,
    }: {
      bookingId: string;
      body: Parameters<typeof updateAdminBooking>[1];
    }) => updateAdminBooking(bookingId, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all });
    },
  });
}

export function useDeleteAdminBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (bookingId: string) => deleteAdminBooking(bookingId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all });
    },
  });
}

/* ============================================================
 * 调试预约
 * ============================================================ */

export const debugBookingKeys = {
  all: ['debug-booking'] as const,
  schedule: (date: string) =>
    [...debugBookingKeys.all, 'schedule', { date }] as const,
  mine: (status: string) =>
    [...debugBookingKeys.all, 'mine', { status }] as const,
  matchPreview: (input: {
    bookingDate: string;
    slotIndex: number;
    sphId: string;
    nickname: string;
    technicianId: string;
  }) => [...debugBookingKeys.all, 'match-preview', input] as const,
  newbie: (bookingDate: string, nickname: string) =>
    [...debugBookingKeys.all, 'newbie', { bookingDate, nickname }] as const,
  hold: () => [...debugBookingKeys.all, 'hold'] as const,
  myBans: () => [...debugBookingKeys.all, 'bans', 'mine'] as const,
  mySchedule: (date: string) =>
    [...debugBookingKeys.all, 'my-schedule', { date }] as const,
  adminSlotBoard: (date: string) =>
    [...debugBookingKeys.all, 'admin-slot-board', { date }] as const,
};

/**
 * 某日档期视图（在岗调试师 × 9 档）。
 * 日期是 queryKey 的一部分，因此切换日期时旧请求的结果会被自动丢弃——无需手写竞态守卫。
 */
export function useDebugSchedule(date: string) {
  return useQuery({
    queryKey: debugBookingKeys.schedule(date),
    queryFn: () => getDebugSchedule(date),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

/** 调试师本人当日排班（短轮询：运营新建/取消后应尽快可见） */
export function useMyDebugSchedule(date: string) {
  return useQuery({
    queryKey: debugBookingKeys.mySchedule(date),
    queryFn: () => getMyDebugSchedule(date),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

/** 管理端：时段管控档期板（全量在职调试师 × 9 档） */
export function useAdminDebugSlotBoard(date: string) {
  return useQuery({
    queryKey: debugBookingKeys.adminSlotBoard(date),
    queryFn: () => getAdminDebugSlotBoard(date),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 15 * 1000,
  });
}

/** 管理端：切换调试档位开放状态（服务端决定写加开还是写调休） */
export function useToggleDebugSlot() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      date: string;
      technicianId: string;
      slotIndex: number;
    }) => toggleDebugSlot(input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: debugBookingKeys.all }),
        queryClient.invalidateQueries({ queryKey: roomMaintenanceKeys.all }),
        queryClient.invalidateQueries({ queryKey: debugAdminKeys.maintenance() }),
      ]);
    },
  });
}

/** 管理端：批量开放或关闭多个调试师档位 */
export function useBatchToggleDebugSlots() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BatchToggleDebugSlotsBody) => batchToggleDebugSlots(body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: debugBookingKeys.all }),
        queryClient.invalidateQueries({ queryKey: roomMaintenanceKeys.all }),
        queryClient.invalidateQueries({ queryKey: debugAdminKeys.maintenance() }),
      ]);
    },
  });
}

/** 我的调试预约（短轮询：状态会被调试师确认、被系统自动释放等外部动作改变） */
export function useMyDebugBookings(status: string) {
  return useQuery({
    queryKey: debugBookingKeys.mine(status),
    queryFn: async () => {
      const res = await getMyDebugBookings(status);
      return res.items;
    },
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

/**
 * 匹配预览（ADR-0022）：候选直播间、线上标识，带调试师时还有撞档裁决。
 *
 * **不是门禁**——资格前置已取消；这里只把「提交后会发生什么」提前说清楚。
 */
export function useDebugMatchPreview(input: {
  bookingDate: string;
  slotIndex: number;
  sphId: string;
  nickname: string;
  /** 选填：带上调试师才计算撞档裁决（ADR-0022 的「能否挤占」） */
  technicianId?: string;
}) {
  const nickname = input.nickname.trim();
  const sphId = input.sphId.trim();
  const technicianId = input.technicianId ?? '';
  const ready =
    /^\d{4}-\d{2}-\d{2}$/.test(input.bookingDate) &&
    input.slotIndex > 0 &&
    Boolean(nickname || sphId);
  return useQuery({
    queryKey: debugBookingKeys.matchPreview({
      bookingDate: input.bookingDate,
      slotIndex: input.slotIndex,
      sphId,
      nickname,
      technicianId,
    }),
    queryFn: () =>
      checkDebugMatchPreview({
        bookingDate: input.bookingDate,
        slotIndex: input.slotIndex,
        sphId,
        nickname,
        technicianId: input.technicianId,
      }),
    enabled: ready,
    staleTime: 30 * 1000,
  });
}

/** 新人判定预检（决定「新人主播」人群是否可选；与档位无关） */
export function useDebugNewbie(bookingDate: string, nickname: string) {
  const trimmed = nickname.trim();
  return useQuery({
    queryKey: debugBookingKeys.newbie(bookingDate, trimmed),
    queryFn: () => checkDebugNewbie(bookingDate, trimmed),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(bookingDate) && Boolean(trimmed),
    staleTime: 30 * 1000,
  });
}

/** 反馈挂起预检（进入发起页时展示区分化提示） */
export function useDebugFeedbackHold() {
  return useQuery({
    queryKey: debugBookingKeys.hold(),
    queryFn: () => getDebugFeedbackHold(),
    staleTime: 30 * 1000,
  });
}

/** 我的封禁记录与累计爽约进度 */
export function useMyDebugBans() {
  return useQuery({
    queryKey: debugBookingKeys.myBans(),
    queryFn: () => getMyDebugBans(),
    staleTime: 30 * 1000,
  });
}

/**
 * 提交封禁申诉（运营侧）。
 * 被驳回后仍可再次提交（申诉是运营唯一的救济通道），因此不设"已提交就锁死"。
 */
export function useSubmitDebugBanAppeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      submitDebugBanAppeal(id, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

export function useCreateDebugBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateDebugBookingBody) => createDebugBooking(body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

export function useCancelDebugBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      cancelDebugBooking(id, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

/**
 * 调试确认（调试师本人；管理员补录走管理端）。
 * `/mine` 会按角色切换归属口径——调试师取到的是分派给自己的任务。
 */
export function useConfirmDebugBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: DebugConfirmationBody }) =>
      confirmDebugBooking(id, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

/* ============================================================
 * 调试预约 —— 管理端
 * ============================================================ */

export const debugAdminKeys = {
  all: ['debug-admin'] as const,
  awaiting: () => [...debugAdminKeys.all, 'awaiting'] as const,
  gaps: () => [...debugAdminKeys.all, 'gaps'] as const,
  bans: () => [...debugAdminKeys.all, 'bans'] as const,
  maintenance: () => [...debugAdminKeys.all, 'maintenance'] as const,
};

/** 待确认列表：已结束但调试师仍未确认的档期（管理员据此提示或补录） */
export function useAwaitingConfirmation() {
  return useQuery({
    queryKey: debugAdminKeys.awaiting(),
    queryFn: () => listAwaitingConfirmation(),
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

/** 反馈缺失清单：已调试但超 24 小时仍缺反馈的档期 */
export function useDebugFeedbackGaps() {
  return useQuery({
    queryKey: debugAdminKeys.gaps(),
    queryFn: () => listDebugFeedbackGaps(),
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchIntervalInBackground: false,
  });
}

/** 封禁记录（含触发场次，含已解除与已到期） */
export function useDebugBanList() {
  return useQuery({
    queryKey: debugAdminKeys.bans(),
    queryFn: () => listDebugBans(),
    staleTime: 30 * 1000,
  });
}

export function useLiftDebugBan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      liftDebugBan(id, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugAdminKeys.bans() });
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

export function useResolveDebugBanAppeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      approved,
      reason,
    }: {
      id: string;
      approved: boolean;
      reason?: string;
    }) => resolveDebugBanAppeal(id, approved, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: debugAdminKeys.bans() });
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}

/** 维保记录列表（管理端暂停面板从里面筛出调试师类型的块） */
export function useRoomMaintenanceList() {
  return useQuery({
    queryKey: debugAdminKeys.maintenance(),
    queryFn: async () => (await listRoomMaintenances()).items,
    staleTime: 30 * 1000,
  });
}

/**
 * 维保写入后的统一失效。
 *
 * 迁移前每个面板写完只重拉自己的列表，因此「时段管控」里关掉一个时段后，
 * 「排班总览」与「房间维保」都不会更新——同一份维保数据有四处读取点
 * （维保列表 / 按日 blocks / 排班总览 / 调试档期可约性），写入方却只知道自己变了。
 * 这里把四条读取路径一次失效掉。
 */
function useInvalidateMaintenanceDomains() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: debugAdminKeys.maintenance() }),
      queryClient.invalidateQueries({ queryKey: roomMaintenanceKeys.all }),
      queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all }),
      queryClient.invalidateQueries({ queryKey: debugBookingKeys.all }),
    ]);
}

export function useCreateRoomMaintenance() {
  const invalidate = useInvalidateMaintenanceDomains();
  return useMutation({
    mutationFn: (body: CreateRoomMaintenanceBody) => createRoomMaintenance(body),
    onSuccess: invalidate,
  });
}

export function useFinishRoomMaintenance() {
  const invalidate = useInvalidateMaintenanceDomains();
  return useMutation({
    mutationFn: (id: string) => finishRoomMaintenance(id),
    onSuccess: invalidate,
  });
}

export function useDeleteRoomMaintenance() {
  const invalidate = useInvalidateMaintenanceDomains();
  return useMutation({
    mutationFn: (id: string) => deleteRoomMaintenance(id),
    onSuccess: invalidate,
  });
}

export function useBatchToggleRoomMaintenance() {
  const invalidate = useInvalidateMaintenanceDomains();
  return useMutation({
    mutationFn: (body: BatchToggleMaintenanceBody) => batchToggleRoomMaintenance(body),
    onSuccess: invalidate,
  });
}

export function useSubmitDebugFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: DebugFeedbackBody }) =>
      submitDebugFeedback(id, body),
    onSuccess: async () => {
      // 反馈提交会解除挂起，因此同时失效挂起预检
      await queryClient.invalidateQueries({ queryKey: debugBookingKeys.all });
    },
  });
}
