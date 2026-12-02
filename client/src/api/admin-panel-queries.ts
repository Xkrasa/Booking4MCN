import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  approveBooking,
  getBanLiftRecords,
  getCancelLogs,
  getConflicts,
  getPendingApprovals,
  getSchedule,
  getSyncInfo,
} from '@/api/admin-schedule';
import {
  getAttendanceCheck,
  getLiveAttendanceList,
  getLiveBannedStreamersDetail,
  getStreamerLedger,
  manualBanStreamer,
  unbanManualStreamer,
  unbanMonthlyStreamer,
  updateLiveAttendance,
  waiveLiveAttendance,
} from '@/api/live-attendance';
import { listMakeupBans, unbanMakeup } from '@/api/makeup-booking';
import {
  getMakeupAttendance,
  getMakeupStreamerLedger,
  recordMakeupAttendance,
  waiveMakeupAttendance,
} from '@/api/makeup-attendance';
import {
  getDashboard,
  getOperatorGroupStats,
  syncWarehouseScores,
} from '@/api/streamer-score';
import {
  deleteResource,
  getRoomGroupOptions,
  listResources,
  listStaff,
  reorderResources,
  reviewStaff,
  setResourceActive,
  setRoomGroups,
  setStaffRole,
  setStaffStatus,
  updateStaff,
  upsertResource,
} from '@/api/staff-resource';
import { adminScheduleKeys } from '@/api/booking-queries';
import { userProfileKeys } from '@/hooks/use-user-profile';
import type {
  DeleteResourceBody,
  ReorderResourcesBody,
  SetResourceActiveBody,
  SetRoomGroupsBody,
  UpsertResourceBody,
} from '@shared/resource';
import type { SetStaffRoleBody, UpdateStaffBody } from '@shared/staff';

/**
 * 管理面板的查询层（`/admin/schedule` 的 data 页签下的 10 个面板）。
 *
 * 为什么单独一个文件而不是塞进 `booking-queries.ts`：后者的域是**预约流程**
 * （直播 / 妆造 / 调试的读写），这里的是**管理运维面板**（封禁、审批、冲突、
 * 看板、考勤、维保）。两者的失效边界不同——运维面板的写入往往要连带失效排班
 * 与封禁域，把两批 key 混在一个文件里会让「谁失效谁」更难看清。
 *
 * 迁移前这些面板全部是 `useState` + `useEffect` + 直连 axios：每次挂载全量拉取、
 * 切 Tab 重新拉取、无缓存、也没有 `isError`/`refetch`。迁移到 react-query 后：
 * - 切 Tab 在 `staleTime` 内直接命中缓存，不再重复请求；
 * - 写入通过 `invalidateQueries` 表达，替代各面板手写的 `await fetchXxx()`；
 * - 顺带修掉迁移前**不存在**的跨域联动（见各 mutation 注释）。
 */

/* ============================================================
 * 解封与豁免记录（#5）
 * ============================================================ */

export const banLiftKeys = {
  all: ['ban-lift-records'] as const,
  list: (domain?: 'live' | 'makeup') =>
    [...banLiftKeys.all, 'list', domain ?? 'all'] as const,
};

/** 解封与豁免记录（整人解封的原因 + 单场豁免的原因与聊天图）；记录区默认收起，展开时才拉取 */
export function useBanLiftRecords(domain?: 'live' | 'makeup', enabled = true) {
  return useQuery({
    queryKey: banLiftKeys.list(domain),
    queryFn: () => getBanLiftRecords(domain),
    staleTime: 30 * 1000,
    enabled,
  });
}

/* ============================================================
 * 直播封禁
 * ============================================================ */

export const liveBanKeys = {
  all: ['live-ban'] as const,
  list: () => [...liveBanKeys.all, 'list'] as const,
};

/** 处于封禁状态的主播（自然月阶梯封禁 + 手动永久封禁，含触发场次明细） */
export function useLiveBanList() {
  return useQuery({
    queryKey: liveBanKeys.list(),
    queryFn: async () => (await getLiveBannedStreamersDetail()).items,
    staleTime: 30 * 1000,
  });
}

/**
 * 主播履约台账（管理端）：按昵称 / SphID 查全部违约与迟到场次（含已豁免）+ 按月折算 + 当前封禁。
 * `keyword` 为空时不发请求（`enabled`），避免空查。
 */
export const streamerLedgerKeys = {
  all: ['streamer-ledger'] as const,  detail: (keyword: string) =>
    [...streamerLedgerKeys.all, 'detail', keyword] as const,
};

export function useStreamerLedger(keyword: string) {
  const kw = keyword.trim();
  return useQuery({
    queryKey: streamerLedgerKeys.detail(kw),
    queryFn: () => getStreamerLedger(kw),
    enabled: kw.length > 0,
    staleTime: 30 * 1000,
  });
}

export const makeupLedgerKeys = {
  all: ['makeup-streamer-ledger'] as const,
  detail: (keyword: string) =>
    [...makeupLedgerKeys.all, 'detail', keyword] as const,
};

export function useMakeupStreamerLedger(keyword: string) {
  const kw = keyword.trim();
  return useQuery({
    queryKey: makeupLedgerKeys.detail(kw),
    queryFn: () => getMakeupStreamerLedger(kw),
    enabled: kw.length > 0,
    staleTime: 30 * 1000,
  });
}

/**
 * 三个封禁写操作共用一套失效：封禁域自身、妆造封禁域（共用手动全站封禁表）、
 * 解封记录区与**履约台账**（直播 + 妆造）：整人解封/手动封禁都会改变台账与记录区。
 */
function useInvalidateBanDomains() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: liveBanKeys.all }),
      queryClient.invalidateQueries({ queryKey: makeupBanKeys.all }),
      queryClient.invalidateQueries({ queryKey: banLiftKeys.all }),
      queryClient.invalidateQueries({ queryKey: streamerLedgerKeys.all }),
      queryClient.invalidateQueries({ queryKey: makeupLedgerKeys.all }),
    ]);
}

export function useUnbanMonthlyStreamer() {
  const invalidate = useInvalidateBanDomains();
  return useMutation({
    mutationFn: (payload: Parameters<typeof unbanMonthlyStreamer>[0]) =>
      unbanMonthlyStreamer(payload),
    onSuccess: invalidate,
  });
}

export function useUnbanManualStreamer() {
  const invalidate = useInvalidateBanDomains();
  return useMutation({
    mutationFn: (id: string) => unbanManualStreamer(id),
    onSuccess: invalidate,
  });
}

export function useManualBanStreamer() {
  const invalidate = useInvalidateBanDomains();
  return useMutation({
    mutationFn: (payload: Parameters<typeof manualBanStreamer>[0]) =>
      manualBanStreamer(payload),
    onSuccess: invalidate,
  });
}

/**
 * 单场违约豁免（#5）：该场不计入月阶梯折算；豁免后封禁可能随派生重算自动解除，
 * 因此同时失效封禁域、考勤域与解封与豁免记录区。
 */
export function useWaiveLiveAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof waiveLiveAttendance>[0]) =>
      waiveLiveAttendance(body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: liveBanKeys.all }),
        queryClient.invalidateQueries({ queryKey: banLiftKeys.all }),
        // 台账视图与直播考勤列表：豁免后场次标记、月度折算与封禁状态都会变
        queryClient.invalidateQueries({ queryKey: streamerLedgerKeys.all }),
        queryClient.invalidateQueries({ queryKey: liveAttendanceKeys.all }),
      ]);
    },
  });
}

/* ============================================================
 * 妆造封禁
 * ============================================================ */

export const makeupBanKeys = {
  all: ['makeup-ban'] as const,
  list: () => [...makeupBanKeys.all, 'list'] as const,
};

/** 妆造封禁记录（全历史折算违约 ≥4 后被封禁，须管理员解除） */
export function useMakeupBanList() {
  return useQuery({
    queryKey: makeupBanKeys.list(),
    queryFn: () => listMakeupBans(),
    staleTime: 30 * 1000,
  });
}

export function useUnbanMakeup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; reason?: string }) =>
      unbanMakeup(args.id, args.reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: makeupBanKeys.all });
      // 妆造封禁的折算分来自妆造考勤判定，解除后考勤页与妆造台账要跟着变
      await queryClient.invalidateQueries({ queryKey: makeupAttendanceKeys.all });
      await queryClient.invalidateQueries({ queryKey: banLiftKeys.all });
      await queryClient.invalidateQueries({ queryKey: makeupLedgerKeys.all });
    },
  });
}

/**
 * 单场违约豁免（#5）：该场不计入妆造封禁折算；折算分低于门槛时系统自动封禁
 * 随重算解除，因此同时失效封禁域、考勤域、解封记录区与妆造台账。
 */
export function useWaiveMakeupAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof waiveMakeupAttendance>[0]) =>
      waiveMakeupAttendance(body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: makeupBanKeys.all });
      await queryClient.invalidateQueries({ queryKey: makeupAttendanceKeys.all });
      await queryClient.invalidateQueries({ queryKey: banLiftKeys.all });
      await queryClient.invalidateQueries({ queryKey: makeupLedgerKeys.all });
    },
  });
}

/* ============================================================
 * 取消记录（只读，分页 + 域/时间维度筛选）
 * ============================================================ */

export const cancelLogKeys = {
  all: ['cancel-logs'] as const,
  list: (params: Parameters<typeof getCancelLogs>[0]) =>
    [...cancelLogKeys.all, 'list', params] as const,
};

export function useCancelLogs(
  params: Parameters<typeof getCancelLogs>[0],
  enabled = true,
) {
  return useQuery({
    queryKey: cancelLogKeys.list(params),
    queryFn: () => getCancelLogs(params),
    enabled: enabled && Boolean(params.startDate && params.endDate),
    staleTime: 30 * 1000,
  });
}

/* ============================================================
 * 冲突日志（只读，分页）
 * ============================================================ */

export const conflictLogKeys = {
  all: ['conflict-log'] as const,
  page: (page: number, pageSize: number) =>
    [...conflictLogKeys.all, 'page', { page, pageSize }] as const,
};

/**
 * 冲突日志分页。
 * 页码是 queryKey 的一部分，因此翻页时旧请求结果不会被误用——
 * 迁移前面板为此手写了一个 `fetchIdRef` 竞态守卫，现在可以删掉。
 */
export function useConflictLogs(page: number, pageSize: number) {
  return useQuery({
    queryKey: conflictLogKeys.page(page, pageSize),
    queryFn: () => getConflicts(page, pageSize),
    staleTime: 30 * 1000,
  });
}

/* ============================================================
 * 待审批
 * ============================================================ */

export const approvalKeys = {
  all: ['approval'] as const,
  pending: () => [...approvalKeys.all, 'pending'] as const,
};

export function usePendingApprovals(enabled = true) {
  return useQuery({
    queryKey: approvalKeys.pending(),
    queryFn: async () => (await getPendingApprovals()).items,
    staleTime: 30 * 1000,
    enabled,
  });
}

export function useApproveBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
      reason,
    }: {
      id: string;
      action: Parameters<typeof approveBooking>[1];
      reason?: string;
    }) => approveBooking(id, action, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      // 审批通过即形成占用、驳回即释放，排班总览必须跟着刷新（迁移前漏了这条）
      await queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all });
    },
  });
}

/* ============================================================
 * 时段管控（某日房间 × 时刻）
 * ============================================================ */

export const dayScheduleKeys = {
  all: ['day-schedule'] as const,
  day: (date: string, type: 'streamer' | 'makeup') =>
    [...dayScheduleKeys.all, 'day', { date, type }] as const,
};

/**
 * 某日房间维度的排班（时段管控面板按日切换，与排班总览的「整周」查询不同）。
 * 复用 `getSchedule` 接口但用独立 key：周视图是按周起点聚合的日查询集合，
 * 这里只需要单日，混用 key 会让缓存命中变得不可预测。
 */
export function useDaySchedule(
  date: string,
  type: 'streamer' | 'makeup',
  enabled = true,
) {
  return useQuery({
    queryKey: dayScheduleKeys.day(date, type),
    queryFn: () => getSchedule(date, type),
    enabled: enabled && Boolean(date),
    staleTime: 30 * 1000,
  });
}

/* ============================================================
 * 数据看板
 * ============================================================ */

export const dashboardKeys = {
  all: ['dashboard'] as const,
  range: (startDate: string, endDate: string) =>
    [...dashboardKeys.all, 'range', { startDate, endDate }] as const,
  operatorGroup: (dimension: 'day' | 'week' | 'month', date: string) =>
    [...dashboardKeys.all, 'operator-group', { dimension, date }] as const,
};

export function useDashboard(startDate: string, endDate: string) {
  return useQuery({
    queryKey: dashboardKeys.range(startDate, endDate),
    queryFn: () => getDashboard(startDate, endDate),
    // 日期区间只影响「每日预约统计」的筛选；主播评分表与金额需要始终加载，
    // 否则未选日期时 data 恒为空，评分表永远停在空态，日期控件也无法出现
    staleTime: 60 * 1000,
  });
}

export function useOperatorGroupStats(
  dimension: 'day' | 'week' | 'month',
  date: string,
  enabled = true,
) {
  return useQuery({
    queryKey: dashboardKeys.operatorGroup(dimension, date),
    queryFn: () => getOperatorGroupStats(dimension, date || undefined),
    enabled,
    staleTime: 60 * 1000,
  });
}

/**
 * 手动触发数仓评分同步。
 *
 * 同步已在服务端改为后台执行（全量 2.4 万+ 行，同步返回会打穿网关超时），
 * 所以这里受理成功后轮询 sync-info，直到 lastSyncTime 推进或超时。
 * 同步会改写评分，完成后再失效整个看板域。
 */
const SYNC_POLL_INTERVAL_MS = 5000;
const SYNC_POLL_TIMEOUT_MS = 3 * 60 * 1000;

async function waitForWarehouseSync(baseline: string | null): Promise<boolean> {
  const deadline = Date.now() + SYNC_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_INTERVAL_MS));
    try {
      const info = await getSyncInfo();
      if (info.lastSyncTime && info.lastSyncTime !== baseline) return true;
    } catch {
      // 轮询失败继续等，超时就报「后台仍在执行」
    }
  }
  return false;
}

export function useSyncWarehouseScores() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const baseline = await getSyncInfo().then(
        (info) => info.lastSyncTime,
        () => null,
      );
      const result = await syncWarehouseScores();
      if (!result.accepted) return { ...result, completed: false };
      const completed = await waitForWarehouseSync(baseline);
      return { ...result, completed };
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      await queryClient.invalidateQueries({ queryKey: syncKeys.info() });
    },
  });
}

/* ============================================================
 * 直播考勤（按日列表 + 自动判定 + 人工改判/标因）
 * ============================================================ */

export const liveAttendanceKeys = {
  all: ['live-attendance'] as const,
  day: (date: string) => [...liveAttendanceKeys.all, 'day', { date }] as const,
};

export function useLiveAttendanceList(date: string) {
  return useQuery({
    queryKey: liveAttendanceKeys.day(date),
    queryFn: () => getLiveAttendanceList(date),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 30 * 1000,
  });
}

export function useUpdateLiveAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      bookingId,
      payload,
    }: {
      bookingId: string;
      payload: Parameters<typeof updateLiveAttendance>[1];
    }) => updateLiveAttendance(bookingId, payload),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: liveAttendanceKeys.all }),
        queryClient.invalidateQueries({ queryKey: liveBanKeys.all }),
        queryClient.invalidateQueries({ queryKey: streamerLedgerKeys.all }),
        queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all }),
      ]);
    },
  });
}

/**
 * 自动判定指定日期的直播考勤。
 *
 * 用 mutation 而不是 query：它是**用户显式点按才发生的一次动作**，且 GET 本身带
 * 判定副作用（服务端会写入判定结果）。放进 query 会在缓存失效时被自动重放，
 * 那是错误的语义。结果由调用方读 `mutation.data`。
 */
export function useRunAttendanceCheck() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (date: string) => getAttendanceCheck(date),
    onSuccess: async () => {
      // 判定结果会影响直播考勤列表、封禁阶梯与台账，全部刷新
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: liveAttendanceKeys.all }),
        queryClient.invalidateQueries({ queryKey: dashboardKeys.all }),
        queryClient.invalidateQueries({ queryKey: liveBanKeys.all }),
        queryClient.invalidateQueries({ queryKey: streamerLedgerKeys.all }),
      ]);
    },
  });
}

/* ============================================================
 * 妆造考勤
 * ============================================================ */

export const makeupAttendanceKeys = {
  all: ['makeup-attendance'] as const,
  day: (date: string) => [...makeupAttendanceKeys.all, 'day', { date }] as const,
};

/** 某日已确认妆造预约 + 考勤录入情况 */
export function useMakeupAttendance(date: string) {
  return useQuery({
    queryKey: makeupAttendanceKeys.day(date),
    queryFn: () => getMakeupAttendance(date),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 30 * 1000,
  });
}

export function useRecordMakeupAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof recordMakeupAttendance>[0]) =>
      recordMakeupAttendance(body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: makeupAttendanceKeys.all });
      // 到岗判定（迟到/违约/缺席）会折算进妆造封禁分，封禁列表与妆造台账要跟着刷新
      await queryClient.invalidateQueries({ queryKey: makeupBanKeys.all });
      await queryClient.invalidateQueries({ queryKey: makeupLedgerKeys.all });
    },
  });
}

/* ============================================================
 * 同步信息（只读）
 * ============================================================ */

export const syncKeys = {
  all: ['sync-info'] as const,
  info: () => [...syncKeys.all, 'info'] as const,
};

export function useSyncInfo(enabled = true) {
  return useQuery({
    queryKey: syncKeys.info(),
    queryFn: () => getSyncInfo(),
    staleTime: 60 * 1000,
    enabled,
  });
}

/* ============================================================
 * 基础数据：人员与角色
 * ============================================================ */

export const staffKeys = {
  all: ['staff'] as const,
  list: () => [...staffKeys.all, 'list'] as const,
};

export function useStaffList() {
  return useQuery({
    queryKey: staffKeys.list(),
    queryFn: () => listStaff(),
    staleTime: 30 * 1000,
  });
}

/**
 * 名册的写操作共用一套失效：名册自身 + **当前用户档案**。
 *
 * 后者不可省：管理员可能正在改自己的角色，或改的正好是当前登录者所属的名册行。
 * 服务端在写入后刷新了进程内快照，前端若只失效名册列表，页面顶部与各入口的角色
 * 仍是旧值，直到一次全量刷新为止——表现为「改了没生效」。
 */
function useInvalidateStaffDomains() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: staffKeys.all }),
      queryClient.invalidateQueries({ queryKey: userProfileKeys.all }),
    ]);
}

export function useSetStaffStatus() {
  const invalidate = useInvalidateStaffDomains();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'disabled' }) =>
      setStaffStatus(id, { status }),
    onSuccess: invalidate,
  });
}

export function useSetStaffRole() {
  const invalidate = useInvalidateStaffDomains();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: SetStaffRoleBody }) =>
      setStaffRole(id, body),
    onSuccess: invalidate,
  });
}

export function useUpdateStaff() {
  const invalidate = useInvalidateStaffDomains();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateStaffBody }) =>
      updateStaff(id, body),
    onSuccess: invalidate,
  });
}

export function useReviewStaff() {
  const invalidate = useInvalidateStaffDomains();
  return useMutation({
    mutationFn: (id: string) => reviewStaff(id),
    onSuccess: invalidate,
  });
}

/* ============================================================
 * 基础数据：排班资源（直播间 / 化妆间）
 * ============================================================ */

export const resourceKeys = {
  all: ['resources'] as const,
  list: () => [...resourceKeys.all, 'list'] as const,
};

export function useResourceList() {
  return useQuery({
    queryKey: resourceKeys.list(),
    queryFn: () => listResources(),
    staleTime: 30 * 1000,
  });
}

/**
 * 资源的写操作要连带失效**房间下拉与排班网格**：
 * 新增/停用一个房间会立即改变「可选的房间」与「网格的列」，
 * 若只失效资源列表，运营那边仍会看到一个已经被停用的房间。
 */
function useInvalidateResourceDomains() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: resourceKeys.all }),
      queryClient.invalidateQueries({ queryKey: adminScheduleKeys.all }),
    ]);
}

export function useUpsertResource() {
  const invalidate = useInvalidateResourceDomains();
  return useMutation({
    mutationFn: (body: UpsertResourceBody) => upsertResource(body),
    onSuccess: invalidate,
  });
}

export function useSetResourceActive() {
  const invalidate = useInvalidateResourceDomains();
  return useMutation({
    mutationFn: (body: SetResourceActiveBody) => setResourceActive(body),
    onSuccess: invalidate,
  });
}

export function useDeleteResource() {
  const invalidate = useInvalidateResourceDomains();
  return useMutation({
    mutationFn: (body: DeleteResourceBody) => deleteResource(body),
    onSuccess: invalidate,
  });
}

export function useReorderResources() {
  const invalidate = useInvalidateResourceDomains();
  return useMutation({
    mutationFn: (body: ReorderResourcesBody) => reorderResources(body),
    onSuccess: invalidate,
  });
}

/**
 * 组选项（数仓组名去重 + 可用性）。服务端数据源本身带 10 分钟正缓存 / 60 秒负缓存
 * （带可用性信号的缓存视图），客户端 staleTime 取 60 秒与负缓存对齐：数仓故障恢复后
 * 最多 1 分钟内「可用」信号就会刷新，不会让管理员对着「数仓不可用」提示干等。
 * `enabled` 传 false 时不请求（配置弹窗只在打开时拉取）。
 */
export function useRoomGroupOptions(enabled: boolean) {
  return useQuery({
    queryKey: [...resourceKeys.all, 'group-options'] as const,
    queryFn: () => getRoomGroupOptions(),
    staleTime: 60 * 1000,
    enabled,
  });
}

export function useSetRoomGroups() {
  const invalidate = useInvalidateResourceDomains();
  return useMutation({
    mutationFn: (body: SetRoomGroupsBody) => setRoomGroups(body),
    onSuccess: invalidate,
  });
}
