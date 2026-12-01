import React from 'react';
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
} from '@/components/ui/empty';
import { cn } from '@/lib/utils';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  /** 管理端嵌入式面板：收敛为单行条，避免大块居中留白 */
  compact?: boolean;
  className?: string;
}

const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}) => {
  if (compact) {
    return (
      <div
        data-slot="empty-state"
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/20 px-3.5 py-2.5 text-xs',
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span data-slot="empty-title" className="font-medium text-foreground">
            {title}
          </span>
          {description && (
            <span data-slot="empty-description" className="text-muted-foreground truncate">
              {description}
            </span>
          )}
        </div>
        {action && <div data-slot="empty-content">{action}</div>}
      </div>
    );
  }

  return (
    <Empty data-slot="empty-state" className={cn('border-none', className)}>
      {icon && (
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
      )}
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
};

export { EmptyState };
export type { EmptyStateProps };
