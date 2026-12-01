import { useEffect, useMemo } from 'react';
import {
  USER_PERMISSIONS,
  type UserPermission,
  type UserRole,
} from '@shared/user-profile';
import {
  setSimulatedRole,
  setSimulationAllowed,
} from '@/lib/role-simulation';
import {
  hasPermission,
  useMyRealProfile,
  useProfileQuery,
  useSimulatedRole,
  userProfileKeys,
} from './user-profile-core';

export { userProfileKeys, useMyRealProfile, useSimulatedRole, hasPermission };

export interface MyRolesState {
  roles: UserRole[];
  permissions: UserPermission[];
  /** profile 请求进行中。角色一律以后端为准；请求未完成时为空集（fail-closed） */
  isAuthorizing: boolean;
}

/**
 * 当前生效的 profile：真实管理员处于「角色模拟」态时，roles/permissions
 * 替换为被模拟角色的（权限矩阵取 `USER_PERMISSIONS`，与后端同一份）。
 * 覆盖只发生在渲染层，写操作由 axios 拦截器阻止（ADR-0014）。
 */
export function useMyUserProfile() {
  const real = useProfileQuery();
  const simulatedRole = useSimulatedRole();

  useEffect(() => {
    const data = real.data;
    if (!data) return;
    const isAdmin = (data.roles ?? []).includes('admin');
    setSimulationAllowed(isAdmin);
    if (simulatedRole && !isAdmin) {
      setSimulatedRole(null);
    }
  }, [real.data, simulatedRole]);

  return useMemo(() => {
    const data = real.data;
    if (!data || !simulatedRole || !(data.roles ?? []).includes('admin')) {
      return real;
    }
    return {
      ...real,
      data: {
        ...data,
        roles: [simulatedRole] as UserRole[],
        permissions: [...USER_PERMISSIONS[simulatedRole]] as UserPermission[],
      },
    };
  }, [real, simulatedRole]);
}

/**
 * 当前用户的角色与权限（含角色模拟覆盖）。
 * 一律以后端为准（ADR-0009），请求失败或未完成时返回空集（fail-closed）。
 */
export function useMyRoles(): MyRolesState {
  const { data, isLoading } = useMyUserProfile();

  return {
    roles: data?.roles ?? [],
    permissions: data?.permissions ?? [],
    isAuthorizing: isLoading,
  };
}
