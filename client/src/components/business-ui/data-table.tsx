import { Fragment, type ReactNode } from 'react';

import { cn } from '@/lib/utils';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { extractApiErrorMessage } from '@/lib/api-error';

/**
 * DataTable — 管理端数据表统一组件（结构化数据网格）。
 *
 * 规格（全站唯一，面板不得私改；配方与守护见 AGENTS.md §2.2 与 test/unit/data-table.spec.ts）：
 * - 吸附表头：L6 标签（text-xs font-medium text-muted-foreground），
 *   sticky 于**唯一**滚动容器（sticky 只对最近 scrollport 生效——垂直滚动与横向滚动
 *   必须合并到同一个容器，否则吸顶失效，评审修复实证）；
 * - 滚动容器 `overflow-auto max-h-[60vh]`：短表自然高度，长表在容器内滚动
 *   （同时解决窄屏横向滚动与长面板把页面撑到 5000px 两个问题）；
 * - 行：发丝线 `border-b border-border/60` + `hover:bg-muted/40`，不用斑马纹；
 * - 数字列：`align: 'right'` → 右对齐 + `font-sans tabular-nums`；
 * - 三态插槽统一走 `components/states`：loading → table 骨架 / empty → EmptyState /
 *   error → ErrorState。**这是「无外壳形态」**：面板已用 AsyncPanelShell 承担三态时
 *   不传这些 props（当前 5 面板即此形态），插槽供独立使用/后续迁移消费；
 * - 纯展示：数据获取留在各面板 hook，这里不取数、不管理请求状态机。
 */
export interface DataTableColumn<T> {
  /** 列键；无 cell 渲染器时作为 row 的字段访问路径 */
  key: string;
  /** 表头文案 */
  header: ReactNode;
  /** 'right' → 数字列：右对齐 + 等宽数字 */
  align?: 'left' | 'right';
  /** 单元格渲染器；缺省时取 row[key]（nullish 显示 —） */
  cell?: (row: T, index: number) => ReactNode;
  /** 单元格附加类名 */
  className?: string;
  /** 表头附加类名 */
  headerClassName?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[];
  rowKey: (row: T, index: number) => string;
  isLoading?: boolean;
  loadingRows?: number;
  /** 空态文案 */
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  /** 管理端嵌入式空态收敛为单行条 */
  emptyCompact?: boolean;
  /** 传入即渲染错误态（优先级高于 loading/空态） */
  error?: unknown;
  onRetry?: () => void;
  /** 行附加类名（高亮、禁用等业务语义） */
  rowClassName?: (row: T, index: number) => string | undefined;
  /** 可选行详情：返回内容时在该行下方渲染一条 bg-muted/20 通栏明细行 */
  rowDetail?: (row: T, index: number) => ReactNode;
  className?: string;
}

const cellFallback = (row: unknown, key: string): ReactNode => {
  const value = (row as Record<string, unknown>)[key];
  return value === null || value === undefined || value === '' ? '—' : String(value);
};

export function DataTable<T>({
  columns,
  data,
  rowKey,
  isLoading = false,
  loadingRows = 5,
  emptyTitle = '暂无数据',
  emptyDescription,
  emptyAction,
  emptyCompact = false,
  error,
  onRetry,
  rowClassName,
  rowDetail,
  className,
}: DataTableProps<T>) {
  if (error !== undefined && error !== null) {
    // ErrorState 自带运行时守卫：onRetry 缺失时渲染禁用重试并打日志。
    // 错误详情透传给用户（服务端领域文案优先），兜底与其默认文案一致。
    return (
      <ErrorState
        description={extractApiErrorMessage(error, '请求出现异常，请重试')}
        onRetry={onRetry as () => void}
        className={className}
      />
    );
  }

  if (isLoading) {
    return (
      <LoadingState
        variant="table"
        rows={loadingRows}
        columns={columns.length}
        className={className}
      />
    );
  }

  if (data.length === 0) {
    return (
      <EmptyState
        compact={emptyCompact}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
        className={className}
      />
    );
  }

  return (
    // 单一 scrollport：垂直（max-h）与横向滚动合并进 table-container，
    // 若外面再包一层滚动容器，sticky 表头会对着不滚动的内层容器、吸顶失效。
    // className（面板传的圆角/边框）跟随滚动容器，保持与旧外壳形态同视觉。
    <Table
      className="text-xs"
      containerClassName={cn('overflow-auto overscroll-contain max-h-[60vh]', className)}
    >
        <TableHeader>
          <TableRow className="sticky top-0 z-10 bg-card hover:bg-transparent">
            {columns.map((col) => (
              <TableHead
                key={col.key}
                className={cn(
                  'text-xs font-medium text-muted-foreground',
                  // border-collapse 下 tr/th 的 border 不随 sticky 滚动（边框由 table 绘制），
                  // 表头底线用 th 内阴影实现，吸附时保持可见
                  'shadow-[inset_0_-1px_0_0_var(--border)]',
                  col.align === 'right' && 'text-right',
                  col.headerClassName,
                )}
              >
                {col.header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row, rowIndex) => {
            const detail = rowDetail?.(row, rowIndex);
            return (
              <Fragment key={rowKey(row, rowIndex)}>
                <TableRow
                  className={cn('hover:bg-muted/40 border-b border-border/60', rowClassName?.(row, rowIndex))}
                >
                  {columns.map((col) => (
                    <TableCell
                      key={col.key}
                      className={cn(
                        col.align === 'right' && 'text-right font-sans tabular-nums',
                        col.className,
                      )}
                    >
                      {col.cell ? col.cell(row, rowIndex) : cellFallback(row, col.key)}
                    </TableCell>
                  ))}
                </TableRow>
                {detail != null && (
                  <TableRow className="bg-muted/20 hover:bg-muted/20 border-b border-border/60">
                    <TableCell colSpan={columns.length}>{detail}</TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
  );
}
