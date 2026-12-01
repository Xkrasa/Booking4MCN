import { logger } from '@/lib/logger';
import { DEFAULT_RELAY_BASE, resolveRelayBase } from '@shared/live-wall-relay';

/**
 * 本机中继地址的**唯一来源**（浏览器侧）。
 *
 * 为什么读环境变量放在客户端而不是 `shared/`：`shared/` 同时被 server 的 tsc 编译，
 * 而 `import.meta.env` 在 CommonJS 下不合法。规则本身（只允许回环）留在 shared 里。
 *
 * 为什么这里允许 `fetch` 而不走 `axiosForBackend`：目标是同一台机器上的静态服务，
 * 没有鉴权、没有租户上下文，也不该被请求层的会话/模拟态拦截器接管。
 * 这是**已登记的例外**（ADR-0020 的媒体边界），不是遗漏。
 */
type ViteEnv = { VITE_LIVE_RELAY_BASE?: string };

const env = (import.meta as ImportMeta & { env?: ViteEnv }).env;
const rawBase = env?.VITE_LIVE_RELAY_BASE;

export const RELAY_BASE = resolveRelayBase(rawBase);

// 配错时回落是设计（大屏降级而不是白屏），但必须留下可查的痕迹，
// 否则「画面一直不出来」会变成难以定位的谜。
if (rawBase?.trim() && RELAY_BASE !== rawBase.trim().replace(/\/+$/u, '')) {
  logger.warn(
    `[live-wall] VITE_LIVE_RELAY_BASE=${rawBase} 不是 http://127.0.0.1[:端口]，已回落到 ${DEFAULT_RELAY_BASE}`,
  );
}
