import type { PostgresJsDatabase } from '@server/platform';
import { roomGroupBinding } from '@server/database/schema';

/**
 * room_group_binding 全量查询 + 按 roomId 内存分组。
 *
 * 绑定表是十位数量级的小表,一次全量查询后内存拼 Map,比逐房间发子查询便宜
 * 且稳定。两个消费方共用同一实现、各取所需:预约侧房间列表过滤
 * (LiveBookingService.getLiveRooms)与管理端资源列表(ResourceAdminService.list)。
 * 组名按字典序返回,展示与派生文案的顺序稳定。
 */
export async function loadBoundGroupsByRoom(
  db: PostgresJsDatabase,
): Promise<Map<string, string[]>> {
  const bindings = await db
    .select({
      roomId: roomGroupBinding.roomId,
      groupName: roomGroupBinding.groupName,
    })
    .from(roomGroupBinding)
    .orderBy(roomGroupBinding.groupName);
  const groupsByRoom = new Map<string, string[]>();
  for (const row of bindings) {
    const groups = groupsByRoom.get(row.roomId) ?? [];
    groups.push(row.groupName);
    groupsByRoom.set(row.roomId, groups);
  }
  return groupsByRoom;
}
