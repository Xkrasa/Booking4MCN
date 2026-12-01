import { useQuery } from '@tanstack/react-query';
import { fetchPublicSettings, type PublicSystemSettings } from '@/api/system-settings';
import { DEFAULT_SYSTEM_SETTINGS } from '@shared/system-settings';

export const systemSettingsKeys = {
  all: ['system-settings'] as const,
  public: () => [...systemSettingsKeys.all, 'public'] as const,
  admin: () => [...systemSettingsKeys.all, 'admin'] as const,
};

export const SYSTEM_SETTINGS_REFRESH_MS = 30 * 1000;

/** 展示字段可用默认名称；任何业务放行都必须检查 data 已成功取得。 */
export function useSystemSettings(): {
  settings: PublicSystemSettings;
  loadedSettings?: PublicSystemSettings;
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
} {
  const query = useQuery({
    queryKey: systemSettingsKeys.public(),
    queryFn: fetchPublicSettings,
    staleTime: 30 * 1000,
    // 大屏、预约页可长期停留且无人刷新；设置变更后须在运行中生效。
    refetchInterval: SYSTEM_SETTINGS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });

  return {
    settings: query.data ?? DEFAULT_SYSTEM_SETTINGS,
    loadedSettings: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}
