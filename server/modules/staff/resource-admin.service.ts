import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { and, count, eq, inArray, isNull } from 'drizzle-orm';

import { liveBooking, liveRoom, makeupBooking, makeupRoom, roomGroupBinding, roomMaintenance } from '@server/database/schema';
import { loadBoundGroupsByRoom } from '@server/common/room-group-bindings';
import { AuditService } from '@server/modules/audit/audit.service';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import {
  normalizeRoomTags,
  RESOURCE_NAME_MAX_LENGTH,
  ROOM_GROUP_NAME_MAX_LENGTH,
  ROOM_TAG_MAX_LENGTH,
  ROOM_TAGS_MAX_COUNT,
  type DeleteResourceBody,
  type ResourceItem,
  type ResourceKind,
  type ResourceListResponse,
  type ResourceMutationResponse,
  type ReorderResourcesBody,
  type RoomGroupOptionsResponse,
  type SetResourceActiveBody,
  type SetRoomGroupsBody,
  type UpsertResourceBody,
} from '@shared/resource';

/** 直播间 / 化妆间元数据描述符：收口双写分支，同时以类型安全方式区分 floor 与绑定组 */
const RESOURCE_META = {
  live: {
    table: liveRoom,
    bookingTable: liveBooking,
    label: '直播间',
    supportsFloor: true,
    supportsGroups: true,
  },
  makeup: {
    table: makeupRoom,
    bookingTable: makeupBooking,
    label: '化妆间',
    supportsFloor: false,
    supportsGroups: false,
  },
} as const;

/**
 * 排班资源（直播间 / 化妆间）的管理端读写。
 *
 * 删除语义分两层：有预约或维保记录（含已取消/已结束）的房间**只可停用**——
 * 硬删除被外键挡住（`live_booking.room_id` / `makeup_booking.room_id` 都指向房间表），
 * 删历史更是禁止；零引用的房间允许硬删（连带删其绑定组行，见 `delete()`）。
 *
 * 两张房间表结构高度相似（name / sortOrder / active，直播间多一个 floor），
 * 因此这里用一个 service 承载，而不是各写一份——它们是**同一种东西的两个实例**，
 * 与「调试师 vs 妆造师」那种规则不同的情况不一样。
 */
@Injectable()
export class ResourceAdminService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly auditService: AuditService,
    /** 组选项数据源：数仓「运营→组」映射的缓存视图，配置与判定同源同鲜度 */
    private readonly externalStreamer: ExternalStreamerService,
  ) {}

  /** 管理端列表：**含已停用**，否则管理员无法把它们恢复回来 */
  async list(): Promise<ResourceListResponse> {
    const live = await this.db
      .select({
        id: liveRoom.id,
        name: liveRoom.name,
        floor: liveRoom.floor,
        tags: liveRoom.tags,
        sortOrder: liveRoom.sortOrder,
        active: liveRoom.active,
      })
      .from(liveRoom)
      .where(isNull(liveRoom.deletedAt))
      .orderBy(liveRoom.sortOrder);

    const makeup = await this.db
      .select({
        id: makeupRoom.id,
        name: makeupRoom.name,
        tags: makeupRoom.tags,
        sortOrder: makeupRoom.sortOrder,
        active: makeupRoom.active,
      })
      .from(makeupRoom)
      .where(isNull(makeupRoom.deletedAt))
      .orderBy(makeupRoom.sortOrder);

    // 绑定组与房间是两张表：主查询不动，绑定经共享 helper 一条全量查询后内存拼回
    // （房间数量是十位数量级，拼内存 Map 比逐房间发子查询便宜且稳定；
    // 与预约侧列表过滤共用 loadBoundGroupsByRoom，避免同形循环各写一份）。
    // 已停用的房间绑定照常返回——绑定跟随房间存在，不随停用消失。
    const groupsByRoom = await loadBoundGroupsByRoom(this.db);
    const refsByRoom = await this.loadReferenceCounts();

    return {
      liveRooms: live.map((row) => ({
        ...toItem('live', row, refsByRoom.live.get(row.id) ?? 0),
        roomGroups: groupsByRoom.get(row.id) ?? [],
      })),
      // 化妆间不做范围绑定（spec 裁定，数据模型不预留）：不出现范围字段
      makeupRooms: makeup.map((row) =>
        toItem('makeup', { ...row, floor: null }, refsByRoom.makeup.get(row.id) ?? 0),
      ),
    };
  }

  /**
   * 每房间的引用记录数（预约 + 维保，含已取消/已结束——历史不可毁），删除门槛的依据。
   * 三条 group-by 全量计数（房间十位数量级、预约行有 date+room 索引），
   * 与绑定组同款「一条查询拼内存 Map」手法。维保记录的 roomId 是无外键的
   * varchar（room_maintenance 不挂 FK），必须在应用层一并计入，否则删房会留下孤儿记录。
   */
  private async loadReferenceCounts(): Promise<{
    live: Map<string, number>;
    makeup: Map<string, number>;
  }> {
    const [liveRows, makeupRows, maintenanceRows] = await Promise.all([
      this.db
        .select({ roomId: liveBooking.roomId, total: count() })
        .from(liveBooking)
        .groupBy(liveBooking.roomId),
      this.db
        .select({ roomId: makeupBooking.roomId, total: count() })
        .from(makeupBooking)
        .groupBy(makeupBooking.roomId),
      this.db
        .select({
          roomType: roomMaintenance.roomType,
          roomId: roomMaintenance.roomId,
          total: count(),
        })
        .from(roomMaintenance)
        .groupBy(roomMaintenance.roomType, roomMaintenance.roomId),
    ]);
    const live = new Map(liveRows.map((row) => [row.roomId, row.total]));
    const makeup = new Map(makeupRows.map((row) => [row.roomId, row.total]));
    for (const row of maintenanceRows) {
      // 只计入房间维保（忽略 debug 调试师 / artist 化妆台维保行，避免串表污染）
      if (row.roomType === 'live') {
        live.set(row.roomId, (live.get(row.roomId) ?? 0) + row.total);
      } else if (row.roomType === 'makeup') {
        makeup.set(row.roomId, (makeup.get(row.roomId) ?? 0) + row.total);
      }
    }
    return { live, makeup };
  }

  /** 新建或重命名（含楼层；化妆间无 floor 列） */
  async upsert(
    body: UpsertResourceBody,
    actor: { userId: string; userName?: string },
  ): Promise<ResourceMutationResponse> {
    const name = (body.name ?? '').trim();
    if (!name) throw new BadRequestException('名称不能为空');
    if (name.length > RESOURCE_NAME_MAX_LENGTH) {
      throw new BadRequestException(`名称不能超过 ${RESOURCE_NAME_MAX_LENGTH} 个字符`);
    }
    const meta = RESOURCE_META[body.kind];
    const floor = meta.supportsFloor ? ((body.floor ?? '').trim() || null) : null;
    const tags = body.tags !== undefined ? validateAndNormalizeRoomTags(body.tags) : undefined;

    if (body.id) {
      const updated = await this.updateResourceRow(
        body.kind,
        body.id,
        name,
        floor,
        tags,
        actor.userId,
      );
      if (updated.length === 0) throw new NotFoundException(`${meta.label}不存在`);
      await this.audit(body.id, actor, {
        action: 'update',
        name,
        floor,
        ...(tags !== undefined ? { tags } : {}),
      });
      return { id: body.id, message: '已更新' };
    }

    const nextOrder = await this.nextSortOrder(body.kind);
    const inserted = await this.insertResourceRow(
      body.kind,
      name,
      floor,
      tags ?? [],
      nextOrder,
    );
    const id = inserted[0]?.id ?? '';
    await this.audit(id, actor, {
      action: 'create',
      name,
      floor,
      ...(tags && tags.length > 0 ? { tags } : {}),
    });
    return { id, message: `已新增${meta.label}` };
  }

  /** 启用 / 停用 */
  async setActive(
    body: SetResourceActiveBody,
    actor: { userId: string; userName?: string },
  ): Promise<ResourceMutationResponse> {
    const meta = RESOURCE_META[body.kind];
    const updated = await this.db
      .update(meta.table)
      .set({ active: body.active, updatedAt: new Date(), updatedBy: actor.userId })
      .where(and(eq(meta.table.id, body.id ?? ''), isNull(meta.table.deletedAt)))
      .returning({ id: meta.table.id });
    if (updated.length === 0) throw new NotFoundException(`${meta.label}不存在`);
    await this.audit(updated[0].id, actor, { action: 'active', active: body.active });
    return { id: updated[0].id, message: body.active ? '已启用' : '已停用' };
  }

  /**
   * 移除房间（零引用硬删，有引用软删保留历史）：
   * - 无预约/维保记录：清理绑定组后物理删除；
   * - 有预约/维保记录：设置 `active = false` 与 `deletedAt = now()`，
   *   从「基础数据管理」与在用下拉中彻底移除，同时完整保留历史预约/维保外键与房间名解析。
   */
  async delete(
    body: DeleteResourceBody,
    actor: { userId: string; userName?: string },
  ): Promise<ResourceMutationResponse> {
    const meta = RESOURCE_META[body.kind];
    const room = await this.db
      .select({ id: meta.table.id, name: meta.table.name })
      .from(meta.table)
      .where(and(eq(meta.table.id, body.id), isNull(meta.table.deletedAt)))
      .limit(1);
    if (room.length === 0) throw new NotFoundException(`${meta.label}不存在`);

    const [bookings, maintenance] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(meta.bookingTable)
        .where(eq(meta.bookingTable.roomId, body.id)),
      this.db
        .select({ total: count() })
        .from(roomMaintenance)
        .where(
          and(eq(roomMaintenance.roomId, body.id), eq(roomMaintenance.roomType, body.kind)),
        ),
    ]);
    const refs = Number(bookings[0]?.total ?? 0) + Number(maintenance[0]?.total ?? 0);

    if (meta.supportsGroups) {
      await this.db.delete(roomGroupBinding).where(eq(roomGroupBinding.roomId, body.id));
    }

    if (refs > 0) {
      await this.db
        .update(meta.table)
        .set({
          active: false,
          deletedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: actor.userId,
        })
        .where(and(eq(meta.table.id, body.id), isNull(meta.table.deletedAt)));
      await this.audit(body.id, actor, {
        action: 'soft_delete',
        name: room[0].name,
        referenceCount: refs,
      });
      return { id: body.id, message: '已移除（历史数据已保留）' };
    }

    await this.db.delete(meta.table).where(eq(meta.table.id, body.id));
    await this.audit(body.id, actor, { action: 'delete', name: room[0].name });
    return { id: body.id, message: '已删除' };
  }

  /** 拖拽排序：下标即新的 sortOrder（校验去重与归属，事务内原子写入） */
  async reorder(
    body: ReorderResourcesBody,
    actor: { userId: string; userName?: string },
  ): Promise<ResourceMutationResponse> {
    const meta = RESOURCE_META[body.kind];
    const table = meta.table;
    const orderedIds = Array.isArray(body.orderedIds) ? body.orderedIds : [];
    if (orderedIds.length === 0) {
      throw new BadRequestException('排序列表不能为空');
    }
    if (new Set(orderedIds).size !== orderedIds.length) {
      throw new BadRequestException('排序列表包含重复的房间标识');
    }

    const existingRows = await this.db
      .select({ id: table.id })
      .from(table)
      .where(isNull(table.deletedAt));
    const existingSet = new Set(existingRows.map((row) => row.id));
    if (orderedIds.some((id) => !existingSet.has(id))) {
      throw new BadRequestException(`排序列表包含不存在或已移除的${meta.label}`);
    }

    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (const [index, id] of orderedIds.entries()) {
        await tx
          .update(table)
          .set({ sortOrder: index, updatedAt: now, updatedBy: actor.userId })
          .where(and(eq(table.id, id), isNull(table.deletedAt)));
      }
    });
    await this.audit(orderedIds[0] ?? '', actor, {
      action: 'reorder',
      orderedIds,
    });
    return { id: orderedIds[0] ?? '', message: '排序已保存' };
  }

  /**
   * 「整存整取」设置直播间的可预约范围（绑定的数仓运营组）。
   *
   * 一次提交该房间的**完整**组集合，与库内现值做差量同步：
   * 只插新增的行、只删移除的行，无差量时什么都不发生（幂等）。
   *
   * 为什么先插后删、不用事务：未绑定 = 不限制、绑定 = 白名单，绑定的**缺席**
   * 不会放行任何人（缺席只是「少了一个白名单来源」，而多绑定只会放宽）。先插新增
   * 再删移除，任何时刻库内集合都是「目标集合 ∪ 旧集合」的超集——不会出现
   * 「管理员刚加的组短暂缺失、该组的运营被误拒」的空窗；差量本身只动几行，
   * 引入事务反而让这条本已安全的路径背上跨语句锁与连接占用的复杂度。
   *
   * 空数组 = 清空全部（房间恢复为不限制）。
   */
  async setRoomGroups(
    body: SetRoomGroupsBody,
    actor: { userId: string; userName?: string },
  ): Promise<ResourceMutationResponse> {
    const roomId = (body.roomId ?? '').trim();
    if (!roomId) throw new BadRequestException('roomId 不能为空');
    const groups = normalizeGroups(body.groups ?? []);

    const room = await this.db
      .select({ id: liveRoom.id })
      .from(liveRoom)
      .where(and(eq(liveRoom.id, roomId), isNull(liveRoom.deletedAt)))
      .limit(1);
    if (room.length === 0) throw new NotFoundException('直播间不存在');

    const existing = await this.db
      .select({ groupName: roomGroupBinding.groupName })
      .from(roomGroupBinding)
      .where(eq(roomGroupBinding.roomId, roomId));

    const existingNames = new Set(existing.map((row) => row.groupName));
    const nextNames = new Set(groups);
    const toInsert = groups.filter((name) => !existingNames.has(name));
    const toDelete = existing
      .map((row) => row.groupName)
      .filter((name) => !nextNames.has(name));

    if (toInsert.length === 0 && toDelete.length === 0) {
      // 幂等：集合没变就不写库也不审计（审计记录的是「变更」，不是「点击」）
      return { id: roomId, message: '绑定组未变化' };
    }

    if (toInsert.length > 0) {
      await this.db
        .insert(roomGroupBinding)
        .values(toInsert.map((name) => ({ roomId, groupName: name })));
    }
    if (toDelete.length > 0) {
      await this.db
        .delete(roomGroupBinding)
        .where(
          and(
            eq(roomGroupBinding.roomId, roomId),
            inArray(roomGroupBinding.groupName, toDelete),
          ),
        );
    }

    await this.audit(roomId, actor, { action: 'roomGroups', groups });
    return { id: roomId, message: '范围已保存' };
  }

  /**
   * 配置弹窗的组选项：数仓「运营→组」映射的组名去重集合 + 可用性信号。
   *
   * 为什么选项来自缓存视图而不是直连数仓：预约判定用的是同一份 10 分钟缓存
   * （getOperatorGroupMembersCached），管理员配的就是判定所用的组名，
   * 「弹窗里看到的」与「十分钟后生效的」不会是两套来源；管理操作低频，
   * 缓存延迟可接受。available=false 表示数仓不可用——groups 恒为空，
   * 调用方（前端）据此禁用配置，绝不允许凭记忆手选出死组。
   */
  async getRoomGroupOptions(): Promise<RoomGroupOptionsResponse> {
    const { map, available } =
      await this.externalStreamer.getOperatorGroupMembersCached();
    const groups = [...new Set(map.values())].sort((a, b) =>
      a.localeCompare(b, 'zh-Hans-CN'),
    );
    return { groups, available };
  }

  /** 更新房间名称（仅直播间含 floor 列，化妆间绝不写 floor 键） */
  private async updateResourceRow(
    kind: ResourceKind,
    id: string,
    name: string,
    floor: string | null,
    tags: string[] | undefined,
    actorId: string,
  ): Promise<Array<{ id: string }>> {
    if (kind === 'live') {
      return this.db
        .update(liveRoom)
        .set({
          name,
          floor,
          ...(tags !== undefined ? { tags } : {}),
          updatedAt: new Date(),
          updatedBy: actorId,
        })
        .where(and(eq(liveRoom.id, id), isNull(liveRoom.deletedAt)))
        .returning({ id: liveRoom.id });
    }
    return this.db
      .update(makeupRoom)
      .set({
        name,
        ...(tags !== undefined ? { tags } : {}),
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(and(eq(makeupRoom.id, id), isNull(makeupRoom.deletedAt)))
      .returning({ id: makeupRoom.id });
  }

  /** 插入新房间（仅直播间含 floor 列） */
  private async insertResourceRow(
    kind: ResourceKind,
    name: string,
    floor: string | null,
    tags: string[],
    sortOrder: number,
  ): Promise<Array<{ id: string }>> {
    if (kind === 'live') {
      return this.db
        .insert(liveRoom)
        .values({ name, floor, tags, sortOrder })
        .returning({ id: liveRoom.id });
    }
    return this.db
      .insert(makeupRoom)
      .values({ name, tags, sortOrder })
      .returning({ id: makeupRoom.id });
  }

  private async nextSortOrder(kind: ResourceKind): Promise<number> {
    const table = RESOURCE_META[kind].table;
    const rows = await this.db.select({ sortOrder: table.sortOrder }).from(table);
    const max = rows.reduce((acc, row) => Math.max(acc, row.sortOrder ?? 0), -1);
    return max + 1;
  }

  private async audit(
    entityId: string,
    actor: { userId: string; userName?: string },
    after: Record<string, unknown>,
  ): Promise<void> {
    // 与名册共用审计表：booking_id 承载「被审计的实体 id」（见 audit.types.ts 的说明）
    await this.auditService.record({
      bookingId: entityId || 'resource',
      actorId: actor.userId,
      actorName: actor.userName,
      action: 'resource.update',
      afterState: after,
    });
  }
}

/**
 * 组名归一化：trim、去空、去重、长度校验。
 * 去重是差量幂等的前提——重复提交带重复值时不会撞 (room_id, group_name) 唯一约束。
 */
function normalizeGroups(groups: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of groups) {
    const name = (raw ?? '').trim();
    if (!name) continue;
    if (name.length > ROOM_GROUP_NAME_MAX_LENGTH) {
      throw new BadRequestException(
        `组名不能超过 ${ROOM_GROUP_NAME_MAX_LENGTH} 个字符`,
      );
    }
    if (seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

function validateAndNormalizeRoomTags(raw: string[]): string[] {
  const tags = normalizeRoomTags(raw);
  if (tags.length > ROOM_TAGS_MAX_COUNT) {
    throw new BadRequestException(`设备标签最多配置 ${ROOM_TAGS_MAX_COUNT} 个`);
  }
  const overlong = tags.find((tag) => tag.length > ROOM_TAG_MAX_LENGTH);
  if (overlong) {
    throw new BadRequestException(
      `单个设备标签不能超过 ${ROOM_TAG_MAX_LENGTH} 个字符`,
    );
  }
  return tags;
}

function toItem(
  kind: ResourceKind,
  row: {
    id: string;
    name: string;
    floor?: string | null;
    tags?: string[] | null;
    sortOrder: number;
    active: boolean;
  },
  referenceCount: number,
): ResourceItem {
  return {
    kind,
    id: row.id,
    name: row.name,
    floor: row.floor ?? null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    sortOrder: row.sortOrder,
    active: row.active,
    referenceCount,
  };
}
