import { useQuery } from '@tanstack/react-query';
import { apiClient as axiosForBackend } from '@/lib/api-client';
import {
  isStreamerRankResponse,
  type StreamerRankDimension,
  type StreamerRankMetric,
  type StreamerRankResponse,
} from '@shared/streamer-rank';

export const STREAMER_RANK_PAYLOAD_ERROR =
  '主播榜数据格式异常（登录可能已失效），请刷新页面后重试';

export const streamerRankKeys = {
  all: ['streamer-rank'] as const,
  query: (dimension: StreamerRankDimension, metric: StreamerRankMetric, anchor: string) =>
    [...streamerRankKeys.all, { dimension, metric, anchor }] as const,
};

export async function getStreamerRank(
  dimension: StreamerRankDimension,
  metric: StreamerRankMetric,
  anchor?: string,
): Promise<StreamerRankResponse> {
  const response = await axiosForBackend.get('/api/admin/dashboard/streamer-rank', {
    params: { dimension, metric, ...(anchor ? { anchor } : {}) },
  });
  if (!isStreamerRankResponse(response.data)) {
    throw new Error(STREAMER_RANK_PAYLOAD_ERROR);
  }
  return response.data;
}

/**
 * 周期榜。服务端已经带 10 分钟缓存（年榜一次扫 365 天），这里再给 2 分钟 staleTime：
 * 翻页回来不该重新闪一次骨架。
 */
export function useStreamerRank(
  dimension: StreamerRankDimension,
  metric: StreamerRankMetric,
  anchor: string,
) {
  return useQuery({
    queryKey: streamerRankKeys.query(dimension, metric, anchor),
    queryFn: () => getStreamerRank(dimension, metric, anchor),
    staleTime: 2 * 60 * 1000,
    retry: 1,
  });
}
