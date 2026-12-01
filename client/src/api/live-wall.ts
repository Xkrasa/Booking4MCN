import { useQuery } from '@tanstack/react-query';
import { apiClient as axiosForBackend } from '@/lib/api-client';
import {
  isLiveWallResponse,
  isLiveWallWeeklyRankResponse,
  isStreamerWeekDetailResponse,
  type LiveWallResponse,
  type LiveWallWeeklyRankMetric,
  type LiveWallWeeklyRankResponse,
  type StreamerWeekDetailResponse,
} from '@shared/live-wall';

export const LIVE_WALL_PAYLOAD_ERROR =
  '大屏数据格式异常（登录可能已失效），请刷新页面后重试';

/**
 * 直播间大屏的数据层。
 *
 * 刷新节奏是**产品决定**而不是实现细节：大屏挂在电视上、无人交互，所以
 * 30s 轮询 + 后台标签页停刷 + 回到前台立即刷（`refetchIntervalInBackground: false`
 * 配合 `refetchOnWindowFocus`）。手机会短的多，这里刻意不用短间隔：房间占用是小时粒度，
 * 30s 只是为了让「换场」和待审批徽标及时出现。
 */
export const LIVE_WALL_REFRESH_MS = 30_000;

/**
 * 本周榜单的刷新节奏：榜单是 T+1 结算的聚合数，与房间墙 30s 刻意错开——
 * 60s 足够新（换周 / 未结算当日数据缓慢推进），又不给数仓翻倍的压力。
 */
export const WEEKLY_RANK_REFRESH_MS = 60_000;

export const liveWallKeys = {
  all: ['live-wall'] as const,
  wall: () => [...liveWallKeys.all, 'wall'] as const,
  streamerWeek: (sphId: string, weekStart: string) =>
    [...liveWallKeys.all, 'streamer-week', { sphId, weekStart }] as const,
  // metric 各占一个键：切换排名依据即时命中缓存，来回翻不用重新打数仓
  weeklyRank: (metric: LiveWallWeeklyRankMetric) =>
    [...liveWallKeys.all, 'weekly-rank', { metric }] as const,
};

export async function getLiveWall(): Promise<LiveWallResponse> {
  const response = await axiosForBackend.get('/api/live-wall');
  if (!isLiveWallResponse(response.data)) throw new Error(LIVE_WALL_PAYLOAD_ERROR);
  return response.data;
}

export async function getStreamerWeek(
  sphId: string,
  weekStart?: string,
): Promise<StreamerWeekDetailResponse> {
  const response = await axiosForBackend.get('/api/live-wall/streamer-week', {
    params: weekStart ? { sphId, weekStart } : { sphId },
  });
  if (!isStreamerWeekDetailResponse(response.data)) {
    throw new Error(LIVE_WALL_PAYLOAD_ERROR);
  }
  return response.data;
}

export function useLiveWall(enabled = true) {
  return useQuery({
    queryKey: liveWallKeys.wall(),
    queryFn: getLiveWall,
    enabled,
    refetchInterval: LIVE_WALL_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    // 大屏要一直显示上一份数据：失败时不要把已经渲染的房间墙清空
    retry: 1,
  });
}

/** 抽屉里的「本周预约」。`sphId` 为 null 时不发请求（抽屉关着） */
export function useStreamerWeek(sphId: string | null, weekStart: string) {
  return useQuery({
    queryKey: liveWallKeys.streamerWeek(sphId ?? '', weekStart),
    queryFn: () => getStreamerWeek(sphId ?? '', weekStart),
    enabled: Boolean(sphId) && Boolean(weekStart),
    staleTime: 60_000,
  });
}

export async function getLiveWallWeeklyRank(
  metric: LiveWallWeeklyRankMetric,
): Promise<LiveWallWeeklyRankResponse> {
  const response = await axiosForBackend.get('/api/live-wall/weekly-rank', {
    params: { metric },
  });
  if (!isLiveWallWeeklyRankResponse(response.data)) {
    throw new Error(LIVE_WALL_PAYLOAD_ERROR);
  }
  return response.data;
}

/** 本周榜单（大屏子页）。区间由服务端自算，前端不接受区间参数 */
export function useLiveWallWeeklyRank(
  metric: LiveWallWeeklyRankMetric,
  enabled = true,
) {
  return useQuery({
    queryKey: liveWallKeys.weeklyRank(metric),
    queryFn: () => getLiveWallWeeklyRank(metric),
    enabled,
    refetchInterval: WEEKLY_RANK_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    // 与房间墙同策略：失败时保留上一份榜单，不把已渲染的行清空
    retry: 1,
  });
}
