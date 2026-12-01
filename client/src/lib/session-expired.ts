/**
 * 会话失效判定（纯函数，无副作用，便于单测）。
 *
 * 背景：网关在 cookie 里找不到 csrf token 时，会直接对所有 `/api` 请求返回 403
 * `Forbidden，csrf token not found in cookie.`，页面拿到的是「接口全挂」而不是
 * 「未登录」，于是各页面只能显示自己的通用错误，用户看不出该刷新页面。
 *
 * 判定只认两种形态：
 * - 401：登录态失效的标准表达；
 * - 403 且响应体里带 csrf 缺失文案：网关层的会话过期。
 *
 * 业务域的 403（例如「无权限查看该主播」）**不算**会话失效，不能弹刷新提示。
 */
const CSRF_HINT = 'csrf token not found';

function readBodyText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data == null) return '';
  try {
    return JSON.stringify(data);
  } catch {
    return '';
  }
}

const SAFE_LOGIN_HOST_SUFFIXES = [
  '.feishu.cn',
  '.feishuapp.com',
  '.feishuapp.net',
  '.larksuite.com',
  '.larkoffice.com',
  '.bytedance.com',
];

/**
 * 校验 `x-login-url` 跳转目标是否安全：
 * 禁止 `javascript:` / `data:` 及任意第三方域名，只允许同源或飞书可信 HTTPS 登录域。
 */
export function isSafeLoginRedirectUrl(
  rawUrl: string,
  currentOrigin?: string,
): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = currentOrigin ? new URL(trimmed, currentOrigin) : new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) return false;

  if (currentOrigin) {
    try {
      const current = new URL(currentOrigin);
      if (parsed.origin === current.origin) {
        return (
          parsed.protocol === 'https:' ||
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1'
        );
      }
    } catch {
      // 忽略非法 currentOrigin
    }
  }

  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return SAFE_LOGIN_HOST_SUFFIXES.some(
    (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
  );
}

export function isSessionExpiredError(error: unknown): boolean {
  const err = error as {
    response?: { status?: number; data?: unknown };
    status?: number;
  };
  const status = err?.response?.status ?? err?.status;
  if (status === 401) return true;
  if (status !== 403) return false;
  return readBodyText(err?.response?.data ?? error).toLowerCase().includes(CSRF_HINT);
}
