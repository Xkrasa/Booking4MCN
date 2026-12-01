import { QrCode, Radio, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  describeRelayProbeFailure,
  type RelayHealth,
  type RelayProbeFailure,
} from '@shared/live-wall-relay';

interface RelayStatusPopoverProps {
  relayHealth: RelayHealth;
  relayFailures: number;
  relayFailure: RelayProbeFailure | null;
  relayNeedsLogin: boolean;
  isFetching: boolean;
  onRefresh: () => void;
  onOpenQr: () => void;
}

/**
 * 顶栏右侧「本机画面源」紧凑状态胶囊 + 诊断浮层。
 *
 * 跨机查看大屏（探测不到 127.0.0.1）属于 ADR-0020 预期结果，收敛在此胶囊里，
 * 避免平时满屏挂刺眼黄条；点击即可随时查看完整探测原因、重试或扫码续期。
 */
export function RelayStatusPopover({
  relayHealth,
  relayFailures,
  relayFailure,
  relayNeedsLogin,
  isFetching,
  onRefresh,
  onOpenQr,
}: RelayStatusPopoverProps) {
  const relayOk = relayFailures === 0 && relayHealth.state === 'ok';
  const isAttention =
    relayNeedsLogin || relayFailure === 'timeout' || relayFailure === 'http';
  const probeCopy = describeRelayProbeFailure(relayFailure);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            relayOk
              ? 'border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground'
              : isAttention
                ? 'border-tone-attention-200 bg-tone-attention-50 text-tone-attention-800 hover:bg-tone-attention-100'
                : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 rounded-full',
              relayOk
                ? 'bg-tone-ok-500'
                : isAttention
                  ? 'bg-tone-attention-600'
                  : 'bg-tone-neutral-400',
            )}
          />
          <span>
            {relayOk
              ? '画面就绪'
              : relayNeedsLogin
                ? '画面需扫码'
                : relayFailures > 0
                  ? '仅排班模式'
                  : '检查画面源'}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 rounded-lg border-border p-3.5">
        <div className="flex items-start gap-2">
          <Radio
            className={cn(
              'mt-0.5 size-4 shrink-0',
              relayOk ? 'text-tone-ok-600' : 'text-tone-attention-600',
            )}
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-foreground">
              {relayOk
                ? '本机画面源运行正常'
                : relayFailures > 0
                  ? probeCopy.headline
                  : relayHealth.message || '正在检查本机画面源'}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {relayOk
                ? '已连接本机中继（127.0.0.1），在播封面与抽屉实时画面可用。'
                : relayFailures > 0
                  ? `${probeCopy.hint} 封面与实时画面降级，排班与流水数据不受影响。`
                  : '画面仅在运行中继的同一台电脑上可见；业务数据保持实时刷新。'}
            </p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-end gap-2 border-t border-border pt-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 rounded-md text-xs"
            onClick={onRefresh}
          >
            <RefreshCw className={cn('size-3', isFetching && 'animate-spin')} />
            重新探测
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 rounded-md text-xs"
            onClick={onOpenQr}
          >
            <QrCode className="size-3" />
            扫码续期
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
