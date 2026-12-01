import axios from 'axios';

import { isSafeLoginRedirectUrl } from './session-expired';
import { reportAuthErrorIfNeeded } from './session-expired-notice';

/**
 * 后端请求客户端（写请求去重）。
 *
 * 使用标准 axios 实例（withCredentials: true 携带 HttpOnly Session Cookie），
 * 并在请求层做同 method + 同 URL + 同参数/同 body 的并发去重。
 */
const base = axios.create({
  baseURL: '/',
  withCredentials: true,
});

const inflight = new Map<string, Promise<unknown>>();

base.interceptors.response.use(
  (response) => response,
  (error) => {
    reportAuthErrorIfNeeded(error);
    if (error?.response?.status === 401 && typeof window !== 'undefined') {
      const loginUrl = error.response?.headers?.['x-login-url'];
      if (
        typeof loginUrl === 'string' &&
        isSafeLoginRedirectUrl(loginUrl, window.location.origin)
      ) {
        window.location.assign(loginUrl);
      } else if (window.location.pathname !== '/login') {
        window.location.assign('/login');
      }
    }
    return Promise.reject(error);
  },
);

function requestKey(
  method: string,
  url: string,
  params: unknown,
  data: unknown,
): string | null {
  try {
    return `${method} ${url} ${JSON.stringify(params ?? null)} ${JSON.stringify(data ?? null)}`;
  } catch {
    // 含不可序列化参数时不做去重（宁可多一发，也不要错合并）
    return null;
  }
}

function once<T>(key: string | null, run: () => Promise<T>): Promise<T> {
  if (!key) return run();
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const pending = run().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

type DeleteConfig = Parameters<typeof base.delete>[1];
type WriteConfig = Parameters<typeof base.post>[2];

export const apiClient = {
  /** 角色模拟态靠请求拦截器阻止写操作，包装层必须透传同一个实例的拦截器 */
  interceptors: base.interceptors,

  get: (url: string, config?: Parameters<typeof base.get>[1]) => base.get(url, config),

  delete: (url: string, config?: DeleteConfig) =>
    once(requestKey('DELETE', url, config?.params, null), () => base.delete(url, config)),

  post: (url: string, data?: unknown, config?: WriteConfig) =>
    once(requestKey('POST', url, config?.params, data), () => base.post(url, data, config)),

  put: (url: string, data?: unknown, config?: WriteConfig) =>
    once(requestKey('PUT', url, config?.params, data), () => base.put(url, data, config)),

  patch: (url: string, data?: unknown, config?: WriteConfig) =>
    once(requestKey('PATCH', url, config?.params, data), () => base.patch(url, data, config)),
};
