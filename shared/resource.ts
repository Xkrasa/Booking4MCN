/**
 * 排班资源（直播间 / 化妆间）的前后端契约。
 *
 * 「资源」与「人员」是两件事：直播间的被占用对象是房间本身，妆造的被占用对象是
 * 「化妆间 × 档位」（妆造师只是被记录的服务者）。因此这里只描述房间，不掺角色。
 */

export type ResourceKind = 'live' | 'makeup';

export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  live: '直播间',
  makeup: '化妆间',
};

export interface ResourceItem {
  kind: ResourceKind;
  id: string;
  name: string;
  /** 楼层（仅直播间有） */
  floor: string | null;
  /** 设备/场景标签（如「绿幕」「4K相机」） */
  tags?: string[];
  sortOrder: number;
  active: boolean;
  /**
   * 可预约范围：绑定的数仓运营组名（仅直播间携带；化妆间不出现该字段）。
   * 空数组 = 不限制（人人可约）；非空 = 白名单（命中任一组才可约）。
   * 已停用的直播间绑定照常返回——绑定跟随房间存在，不随停用消失。
   */
  roomGroups?: string[];
  /**
   * 引用该房间的记录数（预约 + 维保，含已取消/已结束——历史不可毁）。
   * 管理端删除的依据：0 = 可硬删；>0 = 只能停用（外键挡住预约侧硬删，
   * 维保记录无外键但同属历史，一并计入）。
   */
  referenceCount: number;
}

export interface ResourceListResponse {
  liveRooms: ResourceItem[];
  makeupRooms: ResourceItem[];
}

export interface UpsertResourceBody {
  kind: ResourceKind;
  /** 有值 = 更新该资源；留空 = 新建 */
  id?: string;
  name: string;
  floor?: string | null;
  tags?: string[];
}

export interface SetResourceActiveBody {
  kind: ResourceKind;
  id: string;
  active: boolean;
}

/**
 * 移除房间。
 * - 零引用（无预约、无维保记录）：物理删除（直播间绑定组行随之删除）；
 * - 有历史引用：软删除（置 active=false 与 deleted_at，从管理与下单下拉移除，完整保留历史记录）。
 */
export interface DeleteResourceBody {
  kind: ResourceKind;
  id: string;
}

export interface ReorderResourcesBody {
  kind: ResourceKind;
  /** 目标顺序的资源 id 数组；下标即新的 sortOrder */
  orderedIds: string[];
}

export interface ResourceMutationResponse {
  id: string;
  message: string;
}

/**
 * 「整存整取」设置直播间可预约范围：一次提交该房间的**完整**组集合，
 * 服务端与库内现值做差量同步（先插新增、再删移除）。空数组 = 清空（不限制）。
 */
export interface SetRoomGroupsBody {
  roomId: string;
  groups: string[];
}

/**
 * 配置弹窗的组选项：来自数仓「运营→组」映射的组名去重集合。
 * available=false 表示数仓不可用——此时 groups 恒为空，且不允许配置
 * （避免管理员凭记忆手选出永远没人命中的死组）。
 */
export interface RoomGroupOptionsResponse {
  groups: string[];
  available: boolean;
}

/** 组名长度上限（与 schema 的 varchar(100) 对齐） */
export const ROOM_GROUP_NAME_MAX_LENGTH = 100;

/** 资源名称长度上限（与 schema 的 varchar(100) 对齐） */
export const RESOURCE_NAME_MAX_LENGTH = 100;

/** 单个房间最多配置的设备/场景标签数 */
export const ROOM_TAGS_MAX_COUNT = 10;

/** 单个房间设备标签最大字符数 */
export const ROOM_TAG_MAX_LENGTH = 20;

/**
 * 归一化房间设备标签列表：trim、去空、保序去重。
 * 长度/数量超限校验由业务层在写库前显式执行，此函数本身不做静默截断，
 * 以便调用方精确感知并提示超限输入。
 */
export function normalizeRoomTags(raw: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const tag = String(item ?? '').trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

/** 解析逗号/顿号分隔的标签输入串并归一化 */
export function parseRoomTagsInput(text: string): string[] {
  return normalizeRoomTags((text ?? '').split(/[,，、\n]/));
}

/**
 * ADR-0011 历史保真并集：收集「目标区间内有预约 或 有对应域维保块」但不在活跃房集合中的房间 ID。
 */
export function collectMissingHistoricalRoomIds(
  activeRoomIds: ReadonlySet<string>,
  bookingRoomIds: readonly (string | null | undefined)[],
  maintenanceBlocks: readonly { roomType: string; roomId: string }[],
  targetRoomType: 'live' | 'makeup',
): string[] {
  const seen = new Set<string>();
  const missing: string[] = [];
  const collect = (roomId: string | null | undefined) => {
    const id = (roomId ?? '').trim();
    if (!id || activeRoomIds.has(id) || seen.has(id)) return;
    seen.add(id);
    missing.push(id);
  };

  for (const roomId of bookingRoomIds) {
    collect(roomId);
  }
  for (const block of maintenanceBlocks) {
    if (block.roomType === targetRoomType) {
      collect(block.roomId);
    }
  }
  return missing;
}

/**
 * 停用资源的提示语。
 *
 * 刻意写明影响面：停用的房间会**从排班网格与下拉里消失**（历史预约仍在库中，但网格上
 * 不再有它那一列）。直播/妆造域的「行 = 在岗 ∪ 有预约」尚未实现（见
 * `docs/adr/0011-board-rows-are-on-duty-union-booked.md`），
 * 所以这句话是当下唯一的告知渠道——不要把它简化成「确认停用？」。
 */
export const RESOURCE_DISABLE_WARNING =
  '停用后该房间将不再出现在排班网格与下拉中；它已有的历史预约仍保留在系统里，但网格上不再显示该列。';
