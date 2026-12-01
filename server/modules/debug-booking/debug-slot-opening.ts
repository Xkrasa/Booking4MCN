import type { PostgresJsDatabase } from '@server/platform';
import { and, eq } from 'drizzle-orm';
import { debugSlotOpening } from '@server/database/schema';

/**
 * 休息日逐档加开（`debug_slot_opening`）的读写。
 *
 * 语义边界：本表只表达「这一天本来休息，但这一档被管理员开放」。
 * 工作日全员在岗，不需要加开记录；关闭某一档仍走 `room_maintenance`（leave），
 * 两者叠加后的有效状态由调用方（档期板 / 创建校验 / 管理端开关）统一推导。
 */
export interface DebugSlotOpeningKey {
  technicianId: string;
  slotIndex: number;
}

export async function listDebugSlotOpenings(
  db: PostgresJsDatabase,
  date: string,
): Promise<DebugSlotOpeningKey[]> {
  const rows = await db
    .select({
      technicianId: debugSlotOpening.technicianId,
      slotIndex: debugSlotOpening.slotIndex,
    })
    .from(debugSlotOpening)
    .where(eq(debugSlotOpening.bookingDate, date));
  return rows;
}

export async function isDebugSlotOpened(
  db: PostgresJsDatabase,
  date: string,
  technicianId: string,
  slotIndex: number,
): Promise<boolean> {
  const rows = await db
    .select({ id: debugSlotOpening.id })
    .from(debugSlotOpening)
    .where(
      and(
        eq(debugSlotOpening.bookingDate, date),
        eq(debugSlotOpening.technicianId, technicianId),
        eq(debugSlotOpening.slotIndex, slotIndex),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** 重复加开幂等：唯一键冲突直接忽略（管理员连点/重放不会报错） */
export async function addDebugSlotOpening(
  db: PostgresJsDatabase,
  date: string,
  technicianId: string,
  slotIndex: number,
): Promise<void> {
  await db
    .insert(debugSlotOpening)
    .values({ bookingDate: date, technicianId, slotIndex })
    .onConflictDoNothing();
}

/** 取消加开：返回是否真的删掉了记录 */
export async function removeDebugSlotOpening(
  db: PostgresJsDatabase,
  date: string,
  technicianId: string,
  slotIndex: number,
): Promise<boolean> {
  const rows = await db
    .delete(debugSlotOpening)
    .where(
      and(
        eq(debugSlotOpening.bookingDate, date),
        eq(debugSlotOpening.technicianId, technicianId),
        eq(debugSlotOpening.slotIndex, slotIndex),
      ),
    )
    .returning({ id: debugSlotOpening.id });
  return rows.length > 0;
}
