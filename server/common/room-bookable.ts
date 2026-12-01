import { BadRequestException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { PostgresJsDatabase } from '@server/platform';
import { liveRoom, makeupRoom } from '@server/database/schema';

/**
 * 房间有效性守卫（验收票 09，直播/妆造两域共用）：
 * 房间不存在 → 400；已停用 → 400。返回取到的行（含 name / active）。
 *
 * 抽成共享 helper 的原因：combined 联动路径（live-booking.service）与
 * 妆造单独创建（makeup-booking.service）需要**同一条**判定与**同一份**文案——
 * 内联两份迟早漂移（2026-09-20 code review Standards 轴 Duplicated Code）。
 */
export async function requireRoomBookable(
  db: PostgresJsDatabase,
  room: typeof liveRoom | typeof makeupRoom,
  roomId: string,
  kind: 'live' | 'makeup',
): Promise<{ name: string; active: boolean }> {
  const label = kind === 'live' ? '直播间' : '化妆间';
  // live_room / makeup_room 是 codegen 生成的两个同形表类型（id/name/active 同形状），
  // drizzle 的 PgTableWithColumns 按表名泛型化、联合不可直接用——按结构收窄到 live_room 形状
  const t = room as typeof liveRoom;
  const rows = await db
    .select({ name: t.name, active: t.active, deletedAt: t.deletedAt })
    .from(t)
    .where(eq(t.id, roomId))
    .limit(1);
  if (rows.length === 0 || rows[0].deletedAt) {
    throw new BadRequestException(`${label}不存在，请刷新页面后重选`);
  }
  if (!rows[0].active) {
    throw new BadRequestException(`该${label}已停用，不可新建预约`);
  }
  return rows[0];
}
