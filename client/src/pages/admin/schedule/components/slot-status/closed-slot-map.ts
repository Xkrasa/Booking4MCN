import { minutesOverlap } from '@shared/time-interval';

/** 只取判定所需的四个字段，避免把维保块的完整类型（含审计列）耦合进来 */
export interface OverlapBlock {
  roomType: string;
  roomId: string;
  startMinute: number;
  endMinute: number;
}

/** 看板的一行：`key` 是它在本面板里的唯一标识（直播/调试是 id，妆造是 `type:id`） */
export interface ClosedSlotRow {
  key: string;
  roomType: string;
  roomId: string;
}

/** 看板的一列：直播是整点小时，妆造/调试是档位，都折算成当日绝对分钟区间 */
export interface ClosedSlotColumn {
  value: number;
  start: number;
  end: number;
}

/**
 * 由「当日维保块」派生「行 → 已关闭列集合」。
 *
 * 命中口径是**覆盖即关闭**（`minutesOverlap`），与档位面板开关的回收规则同源 ——
 * 两处若用不同口径，会出现「显示已关闭但点不开（找不到可结束的记录）」或反之。
 *
 * 三个域（直播整点 / 调试档位 / 妆造档位）此前各写一份形状相同的三重循环，差异只有
 * 行的 key 与列的分钟区间来源，故收敛到这里。
 */
export function buildClosedSlotMap(
  rows: ClosedSlotRow[],
  columns: ClosedSlotColumn[],
  blocks: OverlapBlock[],
): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const row of rows) {
    const closed = new Set<number>();
    for (const column of columns) {
      const hit = blocks.some(
        (b) =>
          b.roomType === row.roomType &&
          b.roomId === row.roomId &&
          minutesOverlap(column.start, column.end, b.startMinute, b.endMinute),
      );
      if (hit) closed.add(column.value);
    }
    map.set(row.key, closed);
  }
  return map;
}
