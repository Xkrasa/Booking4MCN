import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient as axiosForBackend } from '@/lib/api-client';
import { useCurrentUserProfile } from '@/hooks/use-auth-session';
import type { UserProfileResponse, UserPermission } from '@shared/user-profile';
import {
  getSimulatedRole,
  subscribeSimulation,
  type SimulatedRole,
} from '@/lib/role-simulation';

export const userProfileKeys = {
  all: ['user-profile'] as const,
  me: () => [...userProfileKeys.all, 'me'] as const,
};

async function fetchMyProfile(): Promise<UserProfileResponse> {
  const response = await axiosForBackend.get('/api/me/profile');
  return response.data;
}

/**
 * 后端 profile 原始查询（不套模拟）。
 * 真实身份与「模拟后身份」共享同一缓存键，只发一次请求。
 */
export function useProfileQuery() {
  const currentUser = useCurrentUserProfile();
  return useQuery({
    queryKey: userProfileKeys.me(),
    queryFn: fetchMyProfile,
    enabled: Boolean(currentUser.user_id),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/**
 * **真实身份**（不受角色模拟影响），仅用于「管理员自身能力」判定（如视角切换器与预演入口）。
 */
export function useMyRealProfile() {
  return useProfileQuery();
}

/** 当前模拟的业务角色（无模拟时为 null）；订阅模块级状态，切换后全局即时生效 */
export function useSimulatedRole(): SimulatedRole | null {
  return useSyncExternalStore(
    subscribeSimulation,
    getSimulatedRole,
    getSimulatedRole,
  );
}

export function hasPermission(
  permissions: UserPermission[],
  required: UserPermission,
): boolean {
  return permissions.includes(required);
}
