import { apiClient } from '@/lib/api-client';
import type { SystemSettings } from '@shared/system-settings';

export type PublicSystemSettings = Omit<SystemSettings, 'enableScoreReplacement' | 'replacementMaxDurationHours'>;

export async function fetchPublicSettings(): Promise<PublicSystemSettings> {
  const res = await apiClient.get('/api/settings/public');
  return res.data as PublicSystemSettings;
}

export async function fetchAdminSettings(): Promise<SystemSettings> {
  const res = await apiClient.get('/api/admin/settings');
  return res.data as SystemSettings;
}

export async function updateAdminSettings(
  patch: Partial<SystemSettings>,
): Promise<SystemSettings> {
  const res = await apiClient.put('/api/admin/settings', patch);
  return res.data as SystemSettings;
}
