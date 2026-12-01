import React from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type LoadingVariant = 'table' | 'list' | 'card' | 'grid';

interface LoadingStateProps {
  variant?: LoadingVariant;
  rows?: number;
  columns?: number;
  className?: string;
}

function TableSkeleton({ rows, columns }: { rows: number; columns: number }) {
  return (
    <div className="space-y-2 p-4">
      <div className="flex gap-3 pb-2 border-b border-border/60">
        {Array.from({ length: columns }, (_: unknown, i: number) => (
          <Skeleton key={i} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_: unknown, r: number) => (
        <div key={r} className="flex gap-3 items-center">
          {Array.from({ length: columns }, (_: unknown, c: number) => (
            <Skeleton key={c} className="h-4 flex-1" />
          ))}
        </div>
      ))}
    </div>
  );
}

function ListSkeleton({ rows }: { rows: number }) {
  return (
    <div className="space-y-3 p-4">
      {Array.from({ length: rows }, (_: unknown, i: number) => (
        <div key={i} className="flex items-center gap-3">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-2.5 w-1/2" />
          </div>
          <Skeleton className="h-6 w-16 rounded" />
        </div>
      ))}
    </div>
  );
}

function CardSkeleton({ rows }: { rows: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 p-4">
      {Array.from({ length: rows }, (_: unknown, i: number) => (
        <div key={i} className="rounded-lg border border-border/60 p-4 space-y-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
          <div className="flex gap-2 pt-1">
            <Skeleton className="h-5 w-12 rounded" />
            <Skeleton className="h-5 w-12 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

function GridSkeleton({ rows, columns }: { rows: number; columns: number }) {
  return (
    <div className="p-4 space-y-1.5">
      {Array.from({ length: rows }, (_: unknown, r: number) => (
        <div key={r} className="flex gap-1.5">
          {Array.from({ length: columns }, (_: unknown, c: number) => (
            <Skeleton key={c} className="h-14 flex-1 rounded" />
          ))}
        </div>
      ))}
    </div>
  );
}

const LoadingState: React.FC<LoadingStateProps> = ({
  variant = 'table',
  rows = 5,
  columns = 4,
  className,
}) => {
  const content = () => {
    switch (variant) {
      case 'table':
        return <TableSkeleton rows={rows} columns={columns} />;
      case 'list':
        return <ListSkeleton rows={rows} />;
      case 'card':
        return <CardSkeleton rows={rows} />;
      case 'grid':
        return <GridSkeleton rows={rows} columns={columns} />;
    }
  };

  return (
    <div
      data-slot="loading-state"
      className={cn('w-full', className)}
      aria-busy="true"
      aria-label="加载中"
    >
      {content()}
    </div>
  );
};

export { LoadingState };
export type { LoadingStateProps, LoadingVariant };
