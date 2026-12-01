import { useCallback, useEffect, useMemo, useState, type FC } from 'react';
import { QrCode, RefreshCw } from 'lucide-react';
import { RELAY_BASE } from '@/lib/live-wall-relay';
import { Image } from '@client/src/components/ui/image';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * 中继登录态失效时的扫码续期弹窗。
 *
 * 为什么只在弹窗打开时启动 10s 高频轮询：
 * 页面级 `useLiveWallRelay` 已经在后台轮询 `/status.json`（30s）并负责顶栏状态与提示条。
 * 弹窗打开期间需要尽快感知「扫码完成 / 二维码刷新」，因此仅在弹窗挂载时开启 10s 轮询，
 * 关闭后立即停止，消除过去页面与横幅两套轮询重复请求 `/status.json` 的开销。
 */

export interface RelayLoginState {
  /** 中继是否可达（`/status.json` 能取到） */
  reachable: boolean;
  /** missing | expired | ok | unknown */
  sessionState: string;
  /** 二维码最近一次刷新时刻（ISO），空 = 还没有码 */
  loginQrAt: string;
  /** 失效原因文案（中继给的人话） */
  degraded: string;
}

export const EMPTY_RELAY_STATE: RelayLoginState = {
  reachable: false,
  sessionState: 'unknown',
  loginQrAt: '',
  degraded: '',
};

const STATUS_TIMEOUT_MS = 2000;
const POLL_INTERVAL_MS = 10000;
/**
 * 拿不到二维码时的等待上限：超过后停止转圈，给出可操作的采集机排查提示。
 */
const QR_WAIT_TIMEOUT_MS = 20000;

export async function fetchRelayLoginState(signal?: AbortSignal): Promise<RelayLoginState> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
  try {
    const response = await fetch(`${RELAY_BASE}/status.json`, {
      cache: 'no-store',
      signal: signal ?? controller.signal,
    });
    if (!response.ok) return EMPTY_RELAY_STATE;
    const body = (await response.json()) as {
      sessionState?: string;
      loginQrAt?: string;
      degraded?: string;
    };
    return {
      reachable: true,
      sessionState: body.sessionState ?? 'unknown',
      loginQrAt: body.loginQrAt ?? '',
      degraded: body.degraded ?? '',
    };
  } catch {
    return EMPTY_RELAY_STATE;
  } finally {
    window.clearTimeout(timer);
  }
}

function useRelayLoginState(): {
  state: RelayLoginState;
  probing: boolean;
  refresh: () => void;
} {
  const [state, setState] = useState<RelayLoginState>(EMPTY_RELAY_STATE);
  const [probing, setProbing] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const next = await fetchRelayLoginState();
      if (!cancelled) {
        setState(next);
        setProbing(false);
      }
    };
    void tick();
    const timer = window.setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const refresh = useCallback(() => {
    void fetchRelayLoginState().then((next) => {
      setState(next);
      setProbing(false);
    });
  }, []);

  return useMemo(() => ({ state, probing, refresh }), [state, probing, refresh]);
}

export const RelayQrDialog: FC<{ onClose: () => void }> = ({ onClose }) => {
  const { state, probing, refresh } = useRelayLoginState();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!state.reachable || state.loginQrAt) {
      setGaveUp(false);
      return;
    }
    const timer = window.setTimeout(() => setGaveUp(true), QR_WAIT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [state.reachable, state.loginQrAt]);

  const qrSrc = `${RELAY_BASE}/login-qr.jpg?t=${encodeURIComponent(state.loginQrAt)}`;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-[372px] gap-3 bg-card p-5 shadow-md">
        <DialogHeader className="text-left">
          <DialogTitle className="text-sm font-bold tracking-tight text-foreground">
            微信扫码登录
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            用手机微信扫下方二维码；扫完中继自动恢复，本页 10 秒内自愈。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-center rounded-md border border-border bg-background p-3">
          {probing ? (
            <div className="flex size-[220px] flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <RefreshCw className="size-4 animate-spin" />
              正在探测本机中继…
            </div>
          ) : !state.reachable ? (
            <div className="flex size-[220px] flex-col items-center justify-center gap-2 px-3 text-center text-xs text-muted-foreground">
              <RefreshCw className="size-4" />
              <span className="font-medium text-foreground">探测本机中继失败</span>
              <span className="text-xs leading-relaxed">
                先确认中继在这台机器上运行（<code>python relay.py</code>）；
                若已在跑，则是浏览器拦掉了对 127.0.0.1 的请求，可点下方重试。
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1 h-7 rounded-md text-xs"
                onClick={refresh}
              >
                重新探测
              </Button>
            </div>
          ) : state.loginQrAt ? (
            <Image
              key={state.loginQrAt}
              src={qrSrc}
              alt="微信登录二维码"
              className="size-[220px] object-contain"
            />
          ) : gaveUp ? (
            <div className="flex size-[220px] flex-col items-center justify-center gap-2 px-3 text-center text-xs text-muted-foreground">
              <QrCode className="size-4" />
              <span className="font-medium text-foreground">中继还没有生成二维码</span>
              <span className="text-xs leading-relaxed">
                登录态过期时中继未必停在登录页。请到采集机的 Edge 窗口里扫码；
                窗口已关则重启中继后再点下方重新获取。
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1 h-7 rounded-md text-xs"
                onClick={refresh}
              >
                重新获取
              </Button>
            </div>
          ) : (
            <div className="flex size-[220px] flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <RefreshCw className="size-4 animate-spin" />
              正在获取二维码…
            </div>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          二维码来自本机中继（{RELAY_BASE.replace('http://', '')}），只在运行中继的这台机器上可见。
        </p>
      </DialogContent>
    </Dialog>
  );
};
