import React from 'react';
import { LoadingState, type LoadingVariant } from './loading-state';
import { EmptyState } from './empty-state';
import { ErrorState } from './error-state';

interface AsyncPanelShellProps {
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  isEmpty: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: React.ReactNode;
  emptyAction?: React.ReactNode;
  /** 空态的额外类名（如排班总览需要固定高度 `h-64`） */
  emptyClassName?: string;
  /** 管理端嵌入式面板空态收敛为单行条 */
  emptyCompact?: boolean;
  loadingVariant?: LoadingVariant;
  loadingRows?: number;
  loadingColumns?: number;
  children: React.ReactNode;
}

const AsyncPanelShell: React.FC<AsyncPanelShellProps> = ({
  isLoading,
  isError,
  onRetry,
  isEmpty,
  emptyTitle = '暂无数据',
  emptyDescription,
  emptyIcon,
  emptyAction,
  emptyClassName,
  emptyCompact = false,
  loadingVariant = 'table',
  loadingRows = 5,
  loadingColumns = 4,
  children,
}) => {
  if (isLoading) {
    return (
      <LoadingState
        variant={loadingVariant}
        rows={loadingRows}
        columns={loadingColumns}
      />
    );
  }

  if (isError) {
    return <ErrorState onRetry={onRetry} />;
  }

  if (isEmpty) {
    return (
      <EmptyState
        compact={emptyCompact}
        className={emptyClassName}
        icon={emptyIcon}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  return <>{children}</>;
};

export { AsyncPanelShell };
export type { AsyncPanelShellProps };
