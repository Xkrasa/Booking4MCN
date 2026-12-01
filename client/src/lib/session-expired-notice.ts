import { toast } from 'sonner';

import { isSessionExpiredError } from './session-expired';

/**
 * 会话失效的全局提示（带节流，最多一分钟弹一次）。
 *
 * 为什么要有：会话过期时一轮页面会并发发出 5+ 个请求，全部 403，逐个弹提示会
 * 刷屏；同时页面各自只显示「加载失败」，用户不会想到要刷新。这里给一条常驻、
 * 带「刷新页面」动作的提示，作为唯一出口。
 */
const NOTICE_INTERVAL_MS = 60_000;
let lastShownAt = 0;

export function notifySessionExpired(now = Date.now()): boolean {
  if (now - lastShownAt < NOTICE_INTERVAL_MS) return false;
  lastShownAt = now;
  toast.error('登录状态已过期', {
    id: 'session-expired',
    duration: Infinity,
    description: '当前页面的接口已被网关拒绝，刷新页面重新登录后即可恢复。',
    action: {
      label: '刷新页面',
      onClick: () => window.location.reload(),
    },
  });
  return true;
}

/** 请求失败时的统一入口：命中会话失效就提示，其余错误原样交给调用方 */
export function reportAuthErrorIfNeeded(error: unknown): void {
  if (isSessionExpiredError(error)) notifySessionExpired();
}
