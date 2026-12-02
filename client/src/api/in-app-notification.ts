import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import {
  normalizeInAppNotificationResponse,
  type InAppNotificationListResponse,
} from '@shared/in-app-notification';

export const inAppNotificationKeys = {
  all: ['in-app-notifications'] as const,
  list: () => [...inAppNotificationKeys.all, 'list'] as const,
};

export async function getInAppNotifications(): Promise<InAppNotificationListResponse> {
  const res = await apiClient.get('/api/notifications/in-app');
  return normalizeInAppNotificationResponse(res.data);
}

export async function markInAppNotificationRead(
  id: string,
): Promise<{ success: boolean }> {
  const res = await apiClient.patch(`/api/notifications/in-app/${id}/read`);
  return res.data as { success: boolean };
}

export async function markAllInAppNotificationsRead(): Promise<{
  updatedCount: number;
}> {
  const res = await apiClient.post('/api/notifications/in-app/read-all');
  return res.data as { updatedCount: number };
}

export function useInAppNotifications(enabled = true) {
  return useQuery({
    queryKey: inAppNotificationKeys.list(),
    queryFn: getInAppNotifications,
    enabled,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

export function useMarkInAppNotificationRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => markInAppNotificationRead(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: inAppNotificationKeys.all });
    },
  });
}

export function useMarkAllInAppNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: markAllInAppNotificationsRead,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: inAppNotificationKeys.all });
    },
  });
}
