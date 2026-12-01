import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';

export interface AuthSessionUser {
  user_id: string;
  name: string;
  email: string;
  avatar: string;
}

interface AuthMeResponse {
  authenticated: boolean;
  user: AuthSessionUser | null;
}

export const authSessionKeys = {
  me: ['auth-session', 'me'] as const,
};

async function fetchAuthMe(): Promise<AuthMeResponse> {
  const res = await apiClient.get('/api/auth/me');
  return res.data as AuthMeResponse;
}

/** 获取当前登录用户会话信息（替代平台 useCurrentUserProfile） */
export function useCurrentUserProfile() {
  const query = useQuery({
    queryKey: authSessionKeys.me,
    queryFn: fetchAuthMe,
    staleTime: 60 * 1000,
    retry: false,
  });

  const user = query.data?.authenticated ? query.data.user : null;

  return {
    user_id: user?.user_id ?? '',
    name: user?.name ?? '',
    email: user?.email ?? '',
    avatar: user?.avatar ?? '',
    isLoading: query.isLoading,
    authenticated: Boolean(user?.user_id),
  };
}

export function useAuthActions() {
  const queryClient = useQueryClient();

  const logout = async () => {
    await apiClient.post('/api/auth/logout');
    queryClient.setQueryData(authSessionKeys.me, {
      authenticated: false,
      user: null,
    });
    await queryClient.invalidateQueries();
  };

  return { logout };
}
