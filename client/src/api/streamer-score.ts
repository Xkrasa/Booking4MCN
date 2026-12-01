import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  ImportScoresItem,
  ImportScoresResponse,
  TriggerWarehouseSyncResponse,
  DashboardResponse,
  WeeklyRevenueRanking,
  OperatorGroupDashboardResponse,
} from '@shared/streamer-score';
import type { StreamerOption } from '@shared/makeup-booking';

export async function getStreamers(
  keyword?: string,
): Promise<{ items: StreamerOption[]; total: number }> {
  const response = await axiosForBackend.get('/api/streamers', {
    params: keyword ? { keyword } : undefined,
  });
  return response.data;
}

export async function importScores(
  items: ImportScoresItem[],
): Promise<ImportScoresResponse> {
  const response = await axiosForBackend.post('/api/admin/scores/import', {
    items,
  });
  return response.data;
}

/** 管理员手动触发：从数仓同步主播评分到本地表（后台执行，返回是否受理） */
export async function syncWarehouseScores(): Promise<TriggerWarehouseSyncResponse> {
  const response = await axiosForBackend.post('/api/admin/scores/sync-warehouse');
  return response.data;
}

export async function getDashboard(
  startDate?: string,
  endDate?: string,
): Promise<DashboardResponse> {
  const params: Record<string, string> = {};
  if (startDate) params.startDate = startDate;
  if (endDate) params.endDate = endDate;
  const response = await axiosForBackend.get('/api/admin/dashboard', {
    params,
  });
  return response.data;
}

/** 主播周流水排名（近 7 天） */
export async function getWeeklyRevenue(
  limit = 50,
): Promise<WeeklyRevenueRanking[]> {
  const response = await axiosForBackend.get(
    '/api/admin/dashboard/weekly-revenue',
    { params: { limit } },
  );
  return response.data;
}

/** 运营组看板（日/周/月维度） */
export async function getOperatorGroupStats(
  dimension: 'day' | 'week' | 'month' = 'week',
  date?: string,
): Promise<OperatorGroupDashboardResponse> {
  const params: Record<string, string> = { dimension };
  if (date) params.date = date;
  const response = await axiosForBackend.get(
    '/api/admin/dashboard/operator-group',
    { params },
  );
  return response.data;
}
