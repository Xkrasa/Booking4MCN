import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export type SlotMatrixCellState = 'open' | 'closed' | 'suspended' | 'rest' | 'booked';

export interface SlotMatrixColumn {
  id: string;
  label: string;
  subLabel?: string;
  title?: string;
}

export interface SlotMatrixCell {
  state: SlotMatrixCellState;
  label?: string;
  tooltip: string;
}

export interface SlotMatrixRow {
  id: string;
  name: string;
  badge?: string;
  cells: Record<string, SlotMatrixCell>;
}

interface DragSelection {
  anchorRow: number;
  anchorCol: number;
  currentRow: number;
  currentCol: number;
  action: 'close' | 'open';
}

function getSelectedRect(drag: DragSelection) {
  return {
    minRow: Math.min(drag.anchorRow, drag.currentRow),
    maxRow: Math.max(drag.anchorRow, drag.currentRow),
    minCol: Math.min(drag.anchorCol, drag.currentCol),
    maxCol: Math.max(drag.anchorCol, drag.currentCol),
  };
}

function isActionableFor(state: SlotMatrixCellState, action: 'close' | 'open'): boolean {
  if (state === 'booked') return false;
  return action === 'close' ? state === 'open' : state !== 'open';
}

const CELL_STATE_CLASS: Record<SlotMatrixCellState, string> = {
  open: 'bg-card hover:bg-muted/45',
  closed: 'slot-closed-stripes text-tone-breach-800 hover:brightness-95',
  suspended: 'slot-paused-stripes text-tone-attention-800 hover:brightness-95',
  rest: 'bg-muted/45 text-muted-foreground hover:bg-muted/70',
  booked: 'bg-tone-confirmed-50/90 text-tone-confirmed-950 cursor-not-allowed',
};

const COMPACT_DEFAULT_LABELS: Record<Exclude<SlotMatrixCellState, 'open' | 'booked'>, string> = {
  closed: '关闭',
  suspended: '暂停',
  rest: '休息',
};

/**
 * 统一时段网格组件（直播间 / 化妆间与工位 / 调试师共用）：
 * - 发丝线无缝表格布局，开放态纯白留白（零锁图标/按钮框噪音）；
 * - 单点 1 格即切换该格状态；
 * - 按住左键横向或二维拖动可框选多小时/多资源，松手按起点格方向直接批量生效（Esc 可取消）；
 * - 点击行名或列头可快捷开关整行/整列未预约时段。
 */
const SlotMatrixGrid: React.FC<{
  rowTitle: string;
  columns: SlotMatrixColumn[];
  rows: SlotMatrixRow[];
  compactCells?: boolean;
  busy: boolean;
  minWidthClass?: string;
  onApplyCells: (
    items: Array<{ rowId: string; colId: string }>,
    action: 'close' | 'open',
  ) => void;
}> = ({
  rowTitle,
  columns,
  rows,
  compactCells = false,
  busy,
  minWidthClass = 'min-w-[820px]',
  onApplyCells,
}) => {
  const [drag, setDrag] = useState<DragSelection | null>(null);
  const dragRef = useRef<DragSelection | null>(null);
  const rowsRef = useRef(rows);
  const colsRef = useRef(columns);
  const onApplyRef = useRef(onApplyCells);

  rowsRef.current = rows;
  colsRef.current = columns;
  onApplyRef.current = onApplyCells;

  const updateDrag = (next: DragSelection | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (e: PointerEvent) => {
      const target = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>('[data-matrix-row][data-matrix-col]');
      if (!target) return;
      const rIdx = Number(target.dataset.matrixRow);
      const cIdx = Number(target.dataset.matrixCol);
      const cur = dragRef.current;
      if (
        !cur ||
        Number.isNaN(rIdx) ||
        Number.isNaN(cIdx) ||
        (cur.currentRow === rIdx && cur.currentCol === cIdx)
      ) {
        return;
      }
      updateDrag({ ...cur, currentRow: rIdx, currentCol: cIdx });
    };

    const handlePointerUp = () => {
      const cur = dragRef.current;
      updateDrag(null);
      if (!cur) return;

      const { minRow, maxRow, minCol, maxCol } = getSelectedRect(cur);
      const curRows = rowsRef.current;
      const curCols = colsRef.current;
      const items: Array<{ rowId: string; colId: string }> = [];

      for (let r = minRow; r <= maxRow; r++) {
        const row = curRows[r];
        if (!row) continue;
        for (let c = minCol; c <= maxCol; c++) {
          const col = curCols[c];
          if (!col) continue;
          const cell = row.cells[col.id];
          if (!cell || !isActionableFor(cell.state, cur.action)) continue;
          items.push({ rowId: row.id, colId: col.id });
        }
      }

      if (items.length > 0) {
        onApplyRef.current(items, cur.action);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        updateDrag(null);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDragging]);

  const dragSummary = useMemo(() => {
    if (!drag) return null;
    const { minRow, maxRow, minCol, maxCol } = getSelectedRect(drag);
    const spanCells = (maxRow - minRow + 1) * (maxCol - minCol + 1);
    if (spanCells <= 1) return null;

    let actionCount = 0;
    let skippedBooked = 0;
    for (let r = minRow; r <= maxRow; r++) {
      const row = rows[r];
      if (!row) continue;
      for (let c = minCol; c <= maxCol; c++) {
        const col = columns[c];
        if (!col) continue;
        const cell = row.cells[col.id];
        if (!cell) continue;
        if (cell.state === 'booked') skippedBooked += 1;
        else if (isActionableFor(cell.state, drag.action)) actionCount += 1;
      }
    }
    return {
      action: drag.action,
      actionCount,
      skippedBooked,
      minRow,
      maxRow,
      minCol,
      maxCol,
    };
  }, [drag, rows, columns]);

  if (rows.length === 0 || columns.length === 0) return null;

  const rect = drag ? getSelectedRect(drag) : null;

  return (
    <div className="space-y-2">
      {dragSummary && (
        <div
          className={cn(
            'flex items-center justify-between rounded-md border px-3 py-1.5 text-xs font-medium',
            dragSummary.action === 'close'
              ? 'border-tone-breach-200 bg-tone-breach-50 text-tone-breach-800'
              : 'border-tone-ok-200 bg-tone-ok-50 text-tone-ok-800',
          )}
        >
          <span className="tabular-nums">
            松手后将{dragSummary.action === 'close' ? '关闭/暂停' : '开放'} {dragSummary.actionCount} 格
            {dragSummary.skippedBooked > 0
              ? `（已跳过 ${dragSummary.skippedBooked} 个已预约格）`
              : ''}
          </span>
          <span className="text-muted-foreground">按 Esc 取消本次框选</span>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-border bg-card select-none">
        <table className={cn('w-full border-collapse table-fixed', minWidthClass)}>
          <thead>
            <tr className="border-b border-border bg-muted/35">
              <th
                scope="col"
                className="sticky left-0 z-10 w-44 border-r border-border bg-muted/60 px-3 py-2 text-left text-xs font-semibold text-muted-foreground"
              >
                {rowTitle}
              </th>
              {columns.map((col) => {
                const unbookedRows = rows.filter(
                  (r) => r.cells[col.id]?.state !== 'booked',
                );
                const allNonOpen =
                  unbookedRows.length > 0 &&
                  unbookedRows.every((r) => r.cells[col.id]?.state !== 'open');
                return (
                  <th
                    key={col.id}
                    scope="col"
                    className="border-r border-border/70 last:border-r-0 p-0 text-center"
                  >
                    <button
                      type="button"
                      disabled={busy || unbookedRows.length === 0}
                      onClick={() => {
                        const action = allNonOpen ? 'open' : 'close';
                        const items = unbookedRows
                          .filter((r) =>
                            isActionableFor(r.cells[col.id]?.state ?? 'open', action),
                          )
                          .map((r) => ({ rowId: r.id, colId: col.id }));
                        if (items.length > 0) onApplyCells(items, action);
                      }}
                      title={
                        unbookedRows.length === 0
                          ? `${col.title ?? col.label} 已全部预约`
                          : `${col.title ?? col.label}（点击整列${allNonOpen ? '开放' : '关闭'}）`
                      }
                      className="flex w-full flex-col items-center justify-center px-1 py-2 text-xs font-sans tabular-nums font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {col.subLabel ? (
                        <>
                          <span className="font-sans font-semibold text-foreground leading-tight">
                            {col.subLabel}
                          </span>
                          <span className="leading-tight text-muted-foreground">
                            {col.label}
                          </span>
                        </>
                      ) : (
                        <span>{col.label}</span>
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {rows.map((row, rowIndex) => {
              const unbookedCols = columns.filter(
                (col) => row.cells[col.id]?.state !== 'booked',
              );
              const allNonOpen =
                unbookedCols.length > 0 &&
                unbookedCols.every((col) => row.cells[col.id]?.state !== 'open');

              return (
                <tr
                  key={row.id}
                  className="border-b border-border/70 last:border-b-0"
                >
                  <th
                    scope="row"
                    className="sticky left-0 z-10 border-r border-border bg-card p-0 text-left"
                  >
                    <button
                      type="button"
                      disabled={busy || unbookedCols.length === 0}
                      onClick={() => {
                        const action = allNonOpen ? 'open' : 'close';
                        const items = unbookedCols
                          .filter((col) =>
                            isActionableFor(row.cells[col.id]?.state ?? 'open', action),
                          )
                          .map((col) => ({ rowId: row.id, colId: col.id }));
                        if (items.length > 0) onApplyCells(items, action);
                      }}
                      title={
                        unbookedCols.length === 0
                          ? `${row.name} 当日已全部预约`
                          : `${row.name}（点击整行${allNonOpen ? '开放' : '关闭'}）`
                      }
                      className="flex w-full items-center gap-1.5 px-3 py-2 text-left hover:bg-muted/50 transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      {row.badge && (
                        <span className="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                          {row.badge}
                        </span>
                      )}
                      <span className="truncate text-xs font-semibold text-foreground">
                        {row.name}
                      </span>
                    </button>
                  </th>

                  {columns.map((col, colIndex) => {
                    const cell = row.cells[col.id] ?? {
                      state: 'open' as const,
                      tooltip: `${row.name} ${col.title ?? col.label}`,
                    };
                    const inRect =
                      rect !== null &&
                      rowIndex >= rect.minRow &&
                      rowIndex <= rect.maxRow &&
                      colIndex >= rect.minCol &&
                      colIndex <= rect.maxCol;
                    const willApplyInDrag =
                      inRect &&
                      drag !== null &&
                      isActionableFor(cell.state, drag.action);

                    return (
                      <td
                        key={col.id}
                        data-matrix-row={rowIndex}
                        data-matrix-col={colIndex}
                        title={cell.tooltip}
                        onPointerDown={(e) => {
                          if (e.button !== 0 || busy || cell.state === 'booked') return;
                          e.preventDefault();
                          const targetAction: 'close' | 'open' =
                            cell.state === 'open' ? 'close' : 'open';
                          updateDrag({
                            anchorRow: rowIndex,
                            anchorCol: colIndex,
                            currentRow: rowIndex,
                            currentCol: colIndex,
                            action: targetAction,
                          });
                        }}
                        onPointerEnter={() => {
                          if (!dragRef.current) return;
                          if (
                            dragRef.current.currentRow === rowIndex &&
                            dragRef.current.currentCol === colIndex
                          ) {
                            return;
                          }
                          updateDrag({
                            ...dragRef.current,
                            currentRow: rowIndex,
                            currentCol: colIndex,
                          });
                        }}
                        className={cn(
                          'border-r border-border/70 last:border-r-0 p-0 text-center align-middle transition-colors',
                          compactCells ? 'h-9' : 'h-11 px-1.5',
                          cell.state === 'booked' ? 'cursor-not-allowed' : 'cursor-pointer',
                          CELL_STATE_CLASS[cell.state],
                          willApplyInDrag &&
                            drag?.action === 'close' &&
                            'ring-2 ring-inset ring-tone-breach-500 bg-tone-breach-200/45',
                          willApplyInDrag &&
                            drag?.action === 'open' &&
                            'ring-2 ring-inset ring-tone-ok-500 bg-tone-ok-200/45',
                        )}
                      >
                        {compactCells ? (
                          cell.state === 'booked' ? (
                            <span
                              aria-hidden="true"
                              className="mx-auto block size-2 rounded-full bg-tone-confirmed-500"
                            />
                          ) : null
                        ) : cell.state !== 'open' ? (
                          <span className="block truncate text-xs font-medium leading-tight">
                            {cell.label ||
                              (cell.state === 'booked'
                                ? '已预约'
                                : COMPACT_DEFAULT_LABELS[cell.state])}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default SlotMatrixGrid;
