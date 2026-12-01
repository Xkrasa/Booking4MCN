import { Button } from '@/components/ui/button';

interface ErrorRenderProps {
  error: Error;
  resetErrorBoundary: () => void;
}

/** 开源版全局错误边界回退视图（替代平台 ErrorRender） */
export function ErrorRender({ error, resetErrorBoundary }: ErrorRenderProps) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 space-y-4">
        <div className="space-y-1">
          <h1 className="text-lg font-bold tracking-tight text-foreground">
            页面渲染异常
          </h1>
          <p className="text-sm text-muted-foreground">
            {error?.message || '发生未知前端异常，请刷新或重试。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={resetErrorBoundary} className="rounded-md">
            重试
          </Button>
          <Button
            variant="outline"
            onClick={() => window.location.reload()}
            className="rounded-md"
          >
            刷新页面
          </Button>
        </div>
      </div>
    </div>
  );
}
