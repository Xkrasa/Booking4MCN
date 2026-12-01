import { apiClient } from '@/lib/api-client';
import type {
  CsvImportResult,
  LocalStreamerItem,
  UpsertLocalStreamerPayload,
} from '@shared/local-streamer';

export async function listLocalStreamers(
  keyword?: string,
): Promise<LocalStreamerItem[]> {
  const res = await apiClient.get('/api/admin/local-streamers', {
    params: keyword ? { keyword } : undefined,
  });
  return (res.data?.items ?? []) as LocalStreamerItem[];
}

export async function upsertLocalStreamer(
  payload: UpsertLocalStreamerPayload,
): Promise<{ item: LocalStreamerItem; created: boolean }> {
  const res = await apiClient.post('/api/admin/local-streamers', payload);
  return res.data as { item: LocalStreamerItem; created: boolean };
}

export async function deleteLocalStreamer(id: string): Promise<{ deleted: true }> {
  const res = await apiClient.delete(`/api/admin/local-streamers/${id}`);
  return res.data as { deleted: true };
}

export async function importLocalStreamersCsv(
  csv: string,
): Promise<CsvImportResult> {
  const res = await apiClient.post('/api/admin/local-streamers/import', { csv });
  return res.data as CsvImportResult;
}
