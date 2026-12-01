import type { ReactNode } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * 区块级错误边界。
 *
 * 根级边界会把整站换成错误页——一个看板或一张网格渲染异常，用户就失去了其余所有入口。
 * 这里给"可以独立失败"的大块内容（排班总览、数据看板、管理面板）各套一层：
 * 出错只替换这一块，其余页签仍可用，重试即重置该块状态。
 *
 * 只兜**渲染期异常**；请求失败仍由各面板自己的三态/错误区处理（那些有更精确的文案）。
 */
export function PanelErrorBoundary({
  children,
  title = '这一块没能显示出来',
}: {
  children: ReactNode;
  title?: string;
}) {
  return (
    <ErrorBoundary
      fallbackRender={({ resetErrorBoundary }) => (
        <div
          data-panel-error="true"
          className="flex flex-col items-start gap-3 rounded-lg border border-tone-attention-200 bg-tone-attention-50/70 p-4"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-tone-attention-600" />
            <div>
              <div className="text-sm font-semibold text-tone-attention-950">{title}</div>
              <div className="mt-0.5 text-xs text-tone-attention-900/80">
                页面其余部分不受影响，可重试这一块。
              </div>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={resetErrorBoundary}>
            重试
          </Button>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
