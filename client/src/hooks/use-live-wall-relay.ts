import { useEffect, useState } from 'react';
import type {
  RelayProbeFailure,
  RelayStatusResponse,
} from '@shared/live-wall-relay';
import { RELAY_BASE } from '@/lib/live-wall-relay';

export const RELAY_STATUS_REFRESH_MS = 30_000;

interface RelayState {
  status: RelayStatusResponse | null;
  /** 连续失败才降级：单次慢请求（中继正在给 ffmpeg 出片）不该把正在播的流杀掉 */
  error: boolean;
  /**
   * 失败次数（从不清零以外的地方改）。两个用途刻意分开：
   * - 页面提示用「第一次失败」就要说话（中继一挂，人得马上知道）；
   * - 停流用 `error`（连续 2 次），避免一次慢轮询把正在播的画面打断。
   */
  failures: number;
  consecutiveFailures: number;
  refreshedAt: number;
  /**
   * 最近一次失败的原因（成功即清空）。分档是为了不把「超时」「中继自己报错」
   * 「HTTP 层失败」混成一句「中继未运行」——那是在断言一个没验证过的事实。
   */
  failure: RelayProbeFailure | null;
}

/** 只在投屏页前台轮询本机状态；连续两次失败才标记不可信，期间保留上一份状态。 */
export function useLiveWallRelay(enabled: boolean): RelayState & { refresh: () => void } {
  const [refresh, setRefresh] = useState<() => void>(() => () => {});
  const [state, setState] = useState<RelayState>({
    status: null,
    error: false,
    failures: 0,
    consecutiveFailures: 0,
    refreshedAt: 0,
    failure: null,
  });

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inFlight: AbortController | null = null;
    let timeout: number | null = null;
    let consecutiveFailures = 0;
    const load = async () => {
      if (document.hidden || inFlight) return;
      let httpFailure = false;
      const controller = new AbortController();
      inFlight = controller;
      timeout = window.setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(`${RELAY_BASE}/status.json`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          // 中继可达但自己报错：与「请求根本没出去」是两回事
          httpFailure = true;
          throw new Error(`relay status ${response.status}`);
        }
        const status: RelayStatusResponse = await response.json();
        consecutiveFailures = 0;
        if (active)
          setState({
            status,
            error: false,
            failures: 0,
            consecutiveFailures: 0,
            refreshedAt: Date.now(),
            failure: null,
          });
      } catch (error) {
        consecutiveFailures += 1;
        const failure: RelayProbeFailure = httpFailure
          ? 'http'
          : error instanceof DOMException && error.name === 'AbortError'
            ? 'timeout'
            : 'network';
        if (active) {
          // 第一次失败就把 failures 抬起来给提示条用；error 仍等连续 2 次才置位
          setState((previous) => ({
            ...previous,
            failures: consecutiveFailures,
            error: previous.error || consecutiveFailures >= 2,
            consecutiveFailures,
            refreshedAt: Date.now(),
            failure,
          }));
        }
      } finally {
        if (timeout !== null) window.clearTimeout(timeout);
        timeout = null;
        if (inFlight === controller) inFlight = null;
      }
    };
    // 手动探活：点「刷新」时立刻重探一次，不必等 30s 轮询
    setRefresh(() => () => void load());
    void load();
    const timer = window.setInterval(() => void load(), RELAY_STATUS_REFRESH_MS);
    const onVisibility = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (timeout !== null) window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', onVisibility);
      inFlight?.abort();
    };
  }, [enabled]);

  return { ...state, refresh };
}
