/**
 * 房间维保（OOO）共享契约：
 * - repair=设备检修 | cleaning=日常保洁 | acoustic=隔音改造 | reserved=内部保留
 * - closed=临时关闭（资源） | leave=调休（人员：化妆师/调试师不可用）
 * - 维保时段内该房间不可预约（直播按小时段拦截、妆造按档位分钟区间拦截）
 * - 时间粒度为分钟（0-1440），5 分钟粒度（妆造档位含 14:40/16:20/20:10 等非 15 倍数边界）
 */
import { shiftDateStr } from '@shared/booking-window';
import { formatMinutesToHHmm } from '@shared/makeup-booking';
import { minutesOverlap } from '@shared/time-interval';

export type MaintenanceType = 'repair' | 'cleaning' | 'acoustic' | 'reserved' | 'closed' | 'leave';

export const MAINTENANCE_TYPE_LABELS: Record<MaintenanceType, string> = {
  repair: '设备检修',
  cleaning: '日常保洁',
  acoustic: '隔音改造',
  reserved: '内部保留',
  closed: '临时关闭',
  leave: '调休',
};

export type MaintenanceRoomType = 'live' | 'makeup' | 'artist' | 'debug';

/** 化妆师锁定目标（时间维度跟随化妆间档位） */
export const MAKEUP_ARTIST_SLOT_TARGETS = [
  { id: 'artist_a', name: '化妆台 A (妆造师A)', artistName: '妆造师A' },
  { id: 'artist_b', name: '化妆台 B (妆造师B)', artistName: '妆造师B' },
] as const;

/** 化妆师姓名/标识 → 维保 room_id（精确匹配，避免单字母子串误命中） */
export function resolveMakeupArtistSlotId(artistNameOrId: string): string {
  const trimmed = (artistNameOrId ?? '').trim();
  if (!trimmed) return '';
  const match = MAKEUP_ARTIST_SLOT_TARGETS.find(
    (t) =>
      t.id === trimmed ||
      t.artistName === trimmed ||
      t.name === trimmed,
  );
  return match ? match.id : trimmed;
}

/** 化妆师维保 room_id → 预约表 artist_name（如 artist_a → 妆造师A） */
export function resolveMakeupArtistNameBySlotId(roomId: string): string | null {
  const trimmed = (roomId ?? '').trim();
  if (!trimmed) return null;
  const match = MAKEUP_ARTIST_SLOT_TARGETS.find(
    (t) => t.id === trimmed || t.artistName === trimmed || t.name === trimmed,
  );
  return match ? match.artistName : null;
}

/** 化妆师维保 room_id → 展示名（基于 MAKEUP_ARTIST_SLOT_TARGETS 单一来源） */
export function resolveMakeupArtistSlotLabel(roomId: string): string | null {
  const trimmed = (roomId ?? '').trim();
  if (!trimmed) return null;
  const match = MAKEUP_ARTIST_SLOT_TARGETS.find((t) => t.id === trimmed);
  return match ? match.name : null;
}

/** 校验化妆师维保标识是否合法（支持持久化 id 与展示名） */
export function isValidMakeupArtistSlotId(roomId: string): boolean {
  return MAKEUP_ARTIST_SLOT_TARGETS.some(
    (t) => t.id === roomId || t.artistName === roomId,
  );
}

export interface RoomMaintenanceItem {
  id: string;
  roomType: MaintenanceRoomType;
  roomId: string;
  roomName: string;
  startDate: string;
  endDate: string;
  startMinute: number;
  endMinute: number;
  maintenanceType: MaintenanceType;
  reason: string;
  contactPerson?: string | null;
  status: 'active' | 'finished';
  createdAt: string;
}

export interface CreateRoomMaintenanceBody {
  roomType: MaintenanceRoomType;
  roomId: string;
  /** YYYY-MM-DD（含） */
  startDate: string;
  /** YYYY-MM-DD（含） */
  endDate: string;
  /** 0-1440，5 分钟粒度 */
  startMinute: number;
  endMinute: number;
  maintenanceType: MaintenanceType;
  reason: string;
  contactPerson?: string;
}

/**
 * 维保时段合法性：整数、[0,1440]、start < end、5 分钟粒度。
 *
 * 粒度必须是 5 而不是 15/30：妆造五档后移到 13:00-14:30 / 14:40-16:10 / 16:20-17:50 /
 * 18:30-20:00 / 20:10-21:40 后，880/1000/1120/1220 等分钟值都不是 15 的倍数，
 * 按 15 分钟卡会让「暂停该档」必败（2026-11-06 管理员连点 5 次全部 400）。
 */
export function isValidMaintenanceWindow(
  startMinute: number,
  endMinute: number,
): boolean {
  return (
    Number.isInteger(startMinute) &&
    Number.isInteger(endMinute) &&
    startMinute >= 0 &&
    endMinute <= 1440 &&
    startMinute < endMinute &&
    startMinute % 5 === 0 &&
    endMinute % 5 === 0
  );
}

export interface RoomMaintenanceListResponse {
  items: RoomMaintenanceItem[];
}

/** 某日生效中的维保块（日历 / 预约页展示用） */
export interface MaintenanceBlock {
  id: string;
  roomType: MaintenanceRoomType;
  roomId: string;
  roomName: string;
  startMinute: number;
  endMinute: number;
  maintenanceType: MaintenanceType;
  reason: string;
  contactPerson?: string | null;
}

export interface MaintenanceBlocksResponse {
  date: string;
  items: MaintenanceBlock[];
}

export interface RoomMaintenanceMutationResponse {
  success: boolean;
  message: string;
}

/**
 * 将跨多日维保块裁剪到指定自然日内的分钟区间 `[startMinute, endMinute)`。
 *
 * 三段式跨多日口径：首日用录入 `startMinute`、尾日用录入 `endMinute`，中间日整天 `(0, 1440)`。
 * 当 `date` 不在 `[startDate, endDate]` 内或裁剪后区间为空时返回 `null`。
 */
export function clipMaintenanceBlockToDate(
  block: {
    startDate: string;
    endDate: string;
    startMinute: number;
    endMinute: number;
  },
  date: string,
): { startMinute: number; endMinute: number } | null {
  if (!date || date < block.startDate || date > block.endDate) return null;
  const startMinute = block.startDate === date ? block.startMinute : 0;
  const endMinute = block.endDate === date ? block.endMinute : 1440;
  if (startMinute >= endMinute) return null;
  return { startMinute, endMinute };
}

/**
 * 维保块（可跨多日）在指定自然日与 [startMinute, endMinute) 是否重叠。
 *
 * 复用 `clipMaintenanceBlockToDate` 做日期边界与三段式裁剪，保证展示裁剪与校验判定绝对同源。
 */
export function maintenanceBlockOverlapsDay(
  block: {
    startDate: string;
    endDate: string;
    startMinute: number;
    endMinute: number;
  },
  date: string,
  startMinute: number,
  endMinute: number,
): boolean {
  const clipped = clipMaintenanceBlockToDate(block, date);
  if (!clipped) return false;
  return minutesOverlap(startMinute, endMinute, clipped.startMinute, clipped.endMinute);
}

/** 维保块在小时网格上覆盖的小时集合（日历渲染用） */
export function getMaintenanceBlockHours(block: MaintenanceBlock): Set<number> {
  const hours = new Set<number>();
  const startHour = Math.floor(block.startMinute / 60);
  const endHourExclusive = Math.ceil(block.endMinute / 60);
  for (let h = startHour; h < endHourExclusive && h < 24; h++) hours.add(h);
  return hours;
}

/** 维保块时间描述（HH:mm-HH:mm） */
export function formatMaintenanceRange(startMinute: number, endMinute: number): string {
  return `${formatMinutesToHHmm(startMinute)}-${formatMinutesToHHmm(endMinute)}`;
}

export interface MaintenanceDateSegment {
  startDate: string;
  endDate: string;
  startMinute: number;
  endMinute: number;
}

/**
 * 将跨日或跨时段的维保/调休记录按目标日 `[openStartMinute, openEndMinute)` 精准裁剪拆解：
 * - 未命中时返回 `{ overlapped: false, remainders: [] }`；
 * - 命中且完全被 `[openStartMinute, openEndMinute)` 覆盖时返回 `{ overlapped: true, remainders: [] }`；
 * - 命中部分时拆出目标日之前、目标日左右残余分钟、目标日之后四类片段（严格遵循三段式裁剪口径）。
 */
export function splitMaintenanceBlock(
  block: MaintenanceDateSegment,
  targetDate: string,
  openStartMinute: number,
  openEndMinute: number,
): { overlapped: boolean; remainders: MaintenanceDateSegment[] } {
  const clipped = clipMaintenanceBlockToDate(block, targetDate);
  if (!clipped || !minutesOverlap(openStartMinute, openEndMinute, clipped.startMinute, clipped.endMinute)) {
    return { overlapped: false, remainders: [] };
  }

  const remainders: MaintenanceDateSegment[] = [];

  // 1. 目标日之前的日期
  if (block.startDate < targetDate) {
    const prev = shiftDateStr(targetDate, -1);
    if (block.startDate === prev) {
      remainders.push({
        startDate: block.startDate,
        endDate: block.startDate,
        startMinute: block.startMinute,
        endMinute: 1440,
      });
    } else if (block.startMinute === 0) {
      remainders.push({
        startDate: block.startDate,
        endDate: prev,
        startMinute: 0,
        endMinute: 1440,
      });
    } else {
      remainders.push({
        startDate: block.startDate,
        endDate: block.startDate,
        startMinute: block.startMinute,
        endMinute: 1440,
      });
      remainders.push({
        startDate: shiftDateStr(block.startDate, 1),
        endDate: prev,
        startMinute: 0,
        endMinute: 1440,
      });
    }
  }

  // 2. 目标日当天的左侧与右侧残余
  if (clipped.startMinute < openStartMinute) {
    remainders.push({
      startDate: targetDate,
      endDate: targetDate,
      startMinute: clipped.startMinute,
      endMinute: openStartMinute,
    });
  }
  if (clipped.endMinute > openEndMinute) {
    remainders.push({
      startDate: targetDate,
      endDate: targetDate,
      startMinute: openEndMinute,
      endMinute: clipped.endMinute,
    });
  }

  // 3. 目标日之后的日期
  if (block.endDate > targetDate) {
    const next = shiftDateStr(targetDate, 1);
    if (block.endDate === next) {
      remainders.push({
        startDate: block.endDate,
        endDate: block.endDate,
        startMinute: 0,
        endMinute: block.endMinute,
      });
    } else if (block.endMinute === 1440) {
      remainders.push({
        startDate: next,
        endDate: block.endDate,
        startMinute: 0,
        endMinute: 1440,
      });
    } else {
      remainders.push({
        startDate: next,
        endDate: shiftDateStr(block.endDate, -1),
        startMinute: 0,
        endMinute: 1440,
      });
      remainders.push({
        startDate: block.endDate,
        endDate: block.endDate,
        startMinute: 0,
        endMinute: block.endMinute,
      });
    }
  }

  return { overlapped: true, remainders };
}

export interface BatchMaintenanceSlotItem {
  roomId: string;
  startMinute: number;
  endMinute: number;
}

/** 按对象合并同一天内相邻或重叠的分钟区间，避免批量关闭连续小时产生碎片行 */
export function mergeBatchMaintenanceItems(
  items: BatchMaintenanceSlotItem[],
): BatchMaintenanceSlotItem[] {
  const byRoom = new Map<string, Array<{ startMinute: number; endMinute: number }>>();
  for (const item of items) {
    const list = byRoom.get(item.roomId) ?? [];
    list.push({ startMinute: item.startMinute, endMinute: item.endMinute });
    byRoom.set(item.roomId, list);
  }
  const merged: BatchMaintenanceSlotItem[] = [];
  for (const [roomId, ranges] of byRoom.entries()) {
    ranges.sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && last.roomId === roomId && r.startMinute <= last.endMinute) {
        last.endMinute = Math.max(last.endMinute, r.endMinute);
      } else {
        merged.push({ roomId, startMinute: r.startMinute, endMinute: r.endMinute });
      }
    }
  }
  return merged;
}

export interface BatchToggleMaintenanceBody {
  roomType: 'live' | 'makeup' | 'artist';
  date: string;
  action: 'close' | 'open';
  items: BatchMaintenanceSlotItem[];
  maintenanceType?: MaintenanceType;
  reason?: string;
}

export interface BatchToggleMaintenanceResponse {
  success: boolean;
  updatedCount: number;
  message: string;
}
