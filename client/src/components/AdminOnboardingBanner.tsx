import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Sparkles, X } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { Button } from '@/components/ui/button';

export const ONBOARDING_DISMISSED_KEY = 'mcn:admin-onboarding-dismissed:v1';

function readDismissedFlag(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissedFlag(): void {
  try {
    localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1');
  } catch {
    // 隐私模式或禁用存储时静默忽略，仅关闭本次内存态
  }
}

interface AdminOnboardingBannerProps {
  enabled: boolean;
}

/**
 * 管理员冷启动单行引导条：
 * 仅在真实管理员视角且尚未创建团队账号（账号数 <= 1）时展示直达入口，
 * 帮助新部署在 1 分钟内完成「建房间 -> 导主播 -> 建团队账号」闭环。
 */
export function AdminOnboardingBanner({ enabled }: AdminOnboardingBannerProps) {
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissedFlag());

  const shouldQuery = enabled && !dismissed;
  const { data } = useQuery({
    queryKey: ['auth-accounts'],
    queryFn: async () => {
      const res = await apiClient.get('/api/auth/accounts');
      return res.data as unknown;
    },
    staleTime: 60_000,
    retry: false,
    enabled: shouldQuery,
  });

  if (!shouldQuery || !Array.isArray(data) || data.length > 1) {
    return null;
  }

  const handleDismiss = () => {
    writeDismissedFlag();
    setDismissed(true);
  };

  return (
    <div
      role="region"
      aria-label="管理员初始配置引导"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-tone-confirmed-200 bg-tone-confirmed-50/75 px-3.5 py-2 text-xs text-tone-confirmed-950"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Sparkles className="size-3.5 shrink-0" />
          <span>初始配置：完成基础数据录入即可开始团队排班</span>
        </span>
        <nav aria-label="冷启动快捷入口" className="flex flex-wrap items-center gap-2">
          <Link
            to="/admin/schedule?tab=data&section=basedata"
            className="rounded border border-tone-confirmed-200 bg-card px-2 py-0.5 font-medium text-tone-confirmed-950 transition-colors hover:bg-tone-confirmed-100/70"
          >
            配置直播间
          </Link>
          <Link
            to="/admin/schedule?tab=data&section=streamers"
            className="rounded border border-tone-confirmed-200 bg-card px-2 py-0.5 font-medium text-tone-confirmed-950 transition-colors hover:bg-tone-confirmed-100/70"
          >
            导入主播
          </Link>
          <Link
            to="/admin/schedule?tab=data&section=accounts"
            className="rounded border border-tone-confirmed-200 bg-card px-2 py-0.5 font-medium text-tone-confirmed-950 transition-colors hover:bg-tone-confirmed-100/70"
          >
            创建团队账号
          </Link>
        </nav>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={handleDismiss}
        className="h-6 px-2 text-xs text-tone-confirmed-950 hover:bg-tone-confirmed-100/80 hover:text-tone-confirmed-950"
      >
        <X className="size-3.5" />
        <span>不再提示</span>
      </Button>
    </div>
  );
}
