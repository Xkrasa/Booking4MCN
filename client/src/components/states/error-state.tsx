import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { logger } from '@/lib/logger';

interface ErrorStateProps {
  title?: string;
  description?: string;
  onRetry: () => void;
  retryLabel?: string;
  className?: string;
}

const ErrorState: React.FC<ErrorStateProps> = ({
  title = '数据加载失败',
  description = '请求出现异常，请重试',
  onRetry,
  retryLabel = '重试',
  className,
}) => {
  // 运行时守卫：`onRetry` 在类型上必填，但 JavaScript 调用方仍可能传 undefined。
  // 错误态没有重试就没有出口，所以这里不得静默降级为纯文案——按钮渲染为禁用态并留下
  // 可断言的标记（`data-retry-unavailable`），同时打错误日志，让问题在开发期暴露。
  // 断言见 `test/unit/async-state-components.spec.ts`。
  const retryAvailable = typeof onRetry === 'function';

  if (!retryAvailable) {
    logger.error('[ErrorState] 未传入 onRetry，已降级为不可重试。');
  }

  return (
    <div
      data-slot="error-state"
      data-retry-unavailable={retryAvailable ? undefined : 'true'}
      className={cn(
        'flex flex-col items-center justify-center gap-3 py-10 px-6 text-center',
        className,
      )}
      role="alert"
    >
      <div className="flex size-10 items-center justify-center rounded-lg bg-destructive/10">
        <AlertTriangle className="size-5 text-destructive" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground max-w-xs">{description}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={retryAvailable ? onRetry : undefined}
        disabled={!retryAvailable}
        className="mt-1"
      >
        <RefreshCw className="size-3.5 mr-1.5" />
        {retryLabel}
      </Button>
    </div>
  );
};

export { ErrorState };
export type { ErrorStateProps };
