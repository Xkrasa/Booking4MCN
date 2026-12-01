import { AlertTriangle, Lock, QrCode, RefreshCw } from 'lucide-react';
import {
  describeRelayProbeFailure,
  type RelayHealth,
  type RelayProbeFailure,
} from '@shared/live-wall-relay';
import { PIN_LENGTH } from '../hooks/use-wall-lock';

interface WallStatusBarsProps {
  showWallAlerts?: boolean;
  locked: boolean;
  isErrorWithData: boolean;
  generatedAt?: string;
  metricsDegraded: boolean;
  relayHealth: RelayHealth;
  relayFailures: number;
  relayFailure: RelayProbeFailure | null;
  relayNeedsLogin: boolean;
  onRetry: () => void;
  onOpenQr: () => void;
  onOpenUnlock: () => void;
}

/**
 * 顶栏下方精简状态条（去重收敛版）。
 *
 * 原则：
 * 1. 正常状态零占位；跨机打开（`network` 探测不到 127.0.0.1）归入顶栏状态 Popover，
 *    不再常驻刺眼黄条（ADR-0020：跨机无画面是设计结果，不是故障）。
 * 2. 只有真正需要人工介入的问题才展开单行窄条：接口刷新失败、中继登录失效/异常、数仓断连。
 * 3. 中继登录失效与健康降级合并为同一条，杜绝过去「两条黄条说同一句话」的视觉堆叠。
 * 4. 锁定模式用克制的中性灰条（它是正常展示态，而非故障警告）。
 */
export function WallStatusBars({
  showWallAlerts = true,
  locked,
  isErrorWithData,
  generatedAt,
  metricsDegraded,
  relayHealth,
  relayFailures,
  relayFailure,
  relayNeedsLogin,
  onRetry,
  onOpenQr,
  onOpenUnlock,
}: WallStatusBarsProps) {
  // 仅当本机中继「在跑但出问题」时在主画布上方提醒：登录态失效 / 健康异常 / 超时 / HTTP 报错
  const showRelayAlert =
    showWallAlerts &&
    (relayNeedsLogin ||
      (relayFailures === 0 && relayHealth.state !== 'ok' && relayHealth.state !== 'starting') ||
      (relayFailures > 0 && (relayFailure === 'timeout' || relayFailure === 'http')));

  const probeCopy = describeRelayProbeFailure(relayFailure);

  return (
    <div className="divide-y divide-border/80">
      {showWallAlerts && isErrorWithData && generatedAt && (
        <div className="flex items-center gap-2 border-b border-tone-attention-200 bg-tone-attention-50 px-4 py-1.5 text-xs font-medium text-tone-attention-900 sm:px-5">
          <AlertTriangle className="size-3.5 shrink-0 text-tone-attention-600" />
          <span className="min-w-0 truncate">
            最新一次刷新失败，正在显示上一次成功的数据（
            {new Date(generatedAt).toLocaleTimeString('zh-CN', { hour12: false })}）。
          </span>
          <button
            type="button"
            onClick={onRetry}
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded border border-tone-attention-200 bg-card px-2 py-0.5 text-xs font-semibold text-tone-attention-800 transition-colors hover:bg-tone-attention-100"
          >
            <RefreshCw className="size-3" />
            立即重试
          </button>
        </div>
      )}

      {showRelayAlert && (
        <div className="flex items-center gap-2 border-b border-tone-attention-200 bg-tone-attention-50 px-4 py-1.5 text-xs font-medium text-tone-attention-900 sm:px-5">
          {relayNeedsLogin ? (
            <QrCode className="size-3.5 shrink-0 text-tone-attention-600" />
          ) : (
            <AlertTriangle className="size-3.5 shrink-0 text-tone-attention-600" />
          )}
          <span className="min-w-0 truncate">
            {relayFailures > 0 ? (
              <>
                <strong>{probeCopy.headline}。</strong>
                {probeCopy.hint}
              </>
            ) : (
              relayHealth.message || '画面源登录态失效'
            )}
          </span>
          {relayNeedsLogin && (
            <button
              type="button"
              onClick={onOpenQr}
              className="ml-auto shrink-0 rounded border border-tone-attention-200 bg-card px-2 py-0.5 text-xs font-semibold text-tone-attention-800 transition-colors hover:bg-tone-attention-100"
            >
              扫码续期
            </button>
          )}
        </div>
      )}

      {showWallAlerts && metricsDegraded && (
        <div className="flex items-center gap-2 border-b border-tone-attention-200 bg-tone-attention-50 px-4 py-1.5 text-xs font-medium text-tone-attention-900 sm:px-5">
          <AlertTriangle className="size-3.5 shrink-0 text-tone-attention-600" />
          <span className="min-w-0 truncate">
            经营数据暂不可用（数仓未连通）：格子里的「今日流水」显示为 —，房间与预约仍为实时。
          </span>
        </div>
      )}

      {locked && (
        <div className="flex items-center gap-2 border-b border-border bg-tone-neutral-100 px-4 py-1.5 text-xs font-medium text-muted-foreground sm:px-5">
          <Lock className="size-3.5 shrink-0 text-foreground" />
          <span className="min-w-0 truncate">
            展示模式已锁定：导航与页面跳转已屏蔽，解除需输入 {PIN_LENGTH} 位解锁码
          </span>
          <button
            type="button"
            onClick={onOpenUnlock}
            className="ml-auto shrink-0 rounded border border-border bg-card px-2 py-0.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted"
          >
            解锁
          </button>
        </div>
      )}
    </div>
  );
}
