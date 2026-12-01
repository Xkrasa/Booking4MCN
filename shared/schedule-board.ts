import type { ScheduleCell } from '@shared/admin-schedule';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';

/** 周一至周日中文短标签（全站排班与日期选择器共用单一来源） */
export const SCHEDULE_WEEKDAYS = [
  '周一',
  '周二',
  '周三',
  '周四',
  '周五',
  '周六',
  '周日',
] as const;

/** 小时格式化：0-23 → "09:00"；24 → "24:00"（当天 24 点收播）；跨午夜（endHour <= startHour）次日结束 */
export function formatScheduleHour(hour: number): string {
  if (hour === 24) return '24:00';
  const h = ((hour % 24) + 24) % 24;
  return `${String(h).padStart(2, '0')}:00`;
}

/** 运营组名清洗：取最后一级并过滤占位值 */
export function formatCleanOperatorGroup(groupName?: string | null): string {
  if (!groupName) return '';
  const g = groupName.trim();
  if (!g || g === '-' || g === 'null' || g === '暂无' || g === '未分组') return '';
  const parts = g
    .split(/[-_/]/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts[parts.length - 1] || g;
}

export interface StreamerAttendanceDescription {
  status: NonNullable<ScheduleCell['streamerStatus']>;
  label: '违约' | '迟到' | '正常';
  detail: string;
  /** 状态点 tooltip（含人工标注或系统原因） */
  tooltip: string;
  /** 徽标简短 tooltip（无原因时为空串） */
  badgeTooltip: string;
}

/** 排班格与看板共用的履约状态色调类名映射（单源收口） */
export const ATTENDANCE_STATUS_TONES: Record<
  NonNullable<ScheduleCell['streamerStatus']>,
  { dotClass: string; makeupDotClass: string; badgeClass: string }
> = {
  breach: {
    dotClass: 'bg-tone-breach-500 ring-2 ring-tone-breach-300/60',
    makeupDotClass: 'bg-tone-breach-500 animate-pulse',
    badgeClass: 'text-tone-breach-700 bg-tone-breach-50/90 border-tone-breach-200',
  },
  late: {
    dotClass: 'bg-tone-attention-500 ring-1 ring-tone-attention-300',
    makeupDotClass: 'bg-tone-attention-500',
    badgeClass:
      'text-tone-attention-800 bg-tone-attention-50/90 border-tone-attention-200',
  },
  normal: {
    dotClass: 'bg-tone-ok-500',
    makeupDotClass: 'bg-tone-ok-500',
    badgeClass: 'text-tone-ok-700 bg-tone-ok-50/90 border-tone-ok-200',
  },
};

/** 排班格主播履约状态投影（三色灯 / 徽标 / tooltip 共用） */
export function describeStreamerAttendance(
  cell: Pick<ScheduleCell, 'streamerStatus' | 'attendanceReason' | 'streamerStatusReason'>,
): StreamerAttendanceDescription | null {
  if (!cell.streamerStatus) return null;
  const label: '违约' | '迟到' | '正常' =
    cell.streamerStatus === 'breach'
      ? '违约'
      : cell.streamerStatus === 'late'
        ? '迟到'
        : '正常';
  const detail = cell.attendanceReason?.trim() || cell.streamerStatusReason || '';
  return {
    status: cell.streamerStatus,
    label,
    detail,
    tooltip: detail ? `履约状态：${label}（${detail}）` : `履约状态：${label}`,
    badgeTooltip: detail ? `履约状态：${detail}` : '',
  };
}

/**
 * 妆造卡片关联主播展示文案：
 * - 桌面端（prefixRegular: true）：常规主播带「主播：」前缀，特殊类型带「(新人预约) / (短视频预约)」后缀；
 * - 移动端（prefixRegular: false）：类型已由独立 FieldChip 展示，有主播名时直接返回主播名。
 */
export function describeMakeupAssociatedLabel(
  cell: Pick<ScheduleCell, 'associatedStreamer' | 'bookingType'>,
  opts?: { prefixRegular?: boolean },
): string {
  const prefixRegular = opts?.prefixRegular ?? true;
  const name = cell.associatedStreamer?.trim();
  if (!name) {
    if (cell.bookingType === 'trial') return '待定 (新人预约)';
    if (cell.bookingType === 'short_video') return '待定 (短视频预约)';
    return '待关联主播';
  }
  if (!prefixRegular) return name;
  if (cell.bookingType === 'trial') return `${name} (新人预约)`;
  if (cell.bookingType === 'short_video') return `${name} (短视频预约)`;
  return `主播：${name}`;
}

export interface BookingTimeRangeDescription {
  hasHours: boolean;
  isCross: boolean;
  isNextDaySegment: boolean;
  totalDuration: number;
  timeText: string;
  durationTag: string;
}

/** 排班预约时间段与跨午夜时长投影（网格卡片与紧凑看板共用） */
export function describeBookingTimeRange(
  cell: Pick<ScheduleCell, 'startHour' | 'endHour'>,
  slotIdx: number,
  opts?: {
    separator?: ' - ' | ' – ';
    nextDayPrefix?: string;
    fallbackLabel?: string;
    fallbackSpan?: number;
  },
): BookingTimeRangeDescription {
  const separator = opts?.separator ?? ' - ';
  const nextDayPrefix = opts?.nextDayPrefix ?? '次日 · 全长';
  const hasHours =
    typeof cell.startHour === 'number' && typeof cell.endHour === 'number';
  const isCross = hasHours && cell.endHour! <= cell.startHour!;
  const totalDuration = hasHours
    ? isCross
      ? cell.endHour! + 24 - cell.startHour!
      : cell.endHour! - cell.startHour!
    : (opts?.fallbackSpan ?? 1);
  const isNextDaySegment = isCross && slotIdx === 0;

  const timeText = hasHours
    ? isNextDaySegment
      ? `00:00${separator}${formatScheduleHour(cell.endHour!)}`
      : isCross
        ? `${formatScheduleHour(cell.startHour!)}${separator}次日 ${formatScheduleHour(cell.endHour!)}`
        : `${formatScheduleHour(cell.startHour!)}${separator}${formatScheduleHour(cell.endHour!)}`
    : (opts?.fallbackLabel ?? '');

  const durationTag = isNextDaySegment
    ? `${nextDayPrefix}${totalDuration}h`
    : `${totalDuration}h`;

  return {
    hasHours,
    isCross,
    isNextDaySegment,
    totalDuration,
    timeText,
    durationTag,
  };
}

export interface MaintenanceBlockDescription {
  isLeave: boolean;
  displayLabel: string;
  rangeText: string;
  tooltip: string;
}

/** 维保/调休块展示投影（网格与紧凑看板共用） */
export function describeMaintenanceBlock(
  maintenance: MaintenanceBlock,
): MaintenanceBlockDescription {
  // 人员不可用（化妆师行 / leave 调休）与资源维保区分展示；
  // 历史 reserved+文案 的调休行仍按 roomType 识别
  const isLeave =
    maintenance.roomType === 'artist' || maintenance.maintenanceType === 'leave';
  const displayLabel = isLeave
    ? maintenance.reason || '调休'
    : MAINTENANCE_TYPE_LABELS[maintenance.maintenanceType] || '维护关闭';
  const rangeText = formatMaintenanceRange(
    maintenance.startMinute,
    maintenance.endMinute,
  );
  const tooltip = `${maintenance.roomName || (isLeave ? '调休' : '维保')} ${rangeText} ${displayLabel}：${maintenance.reason}${
    maintenance.contactPerson ? `（负责人：${maintenance.contactPerson}）` : ''
  }`;
  return { isLeave, displayLabel, rangeText, tooltip };
}

export interface PositiveMetricsDescription {
  revenue: number | null;
  duration: number | null;
  hasAny: boolean;
}

/** 实播流水与实播时长正数提取（过滤 null / NaN / <=0） */
export function extractPositiveMetrics(
  cell: Pick<ScheduleCell, 'actualRevenue' | 'actualDuration'>,
): PositiveMetricsDescription {
  const revenue =
    typeof cell.actualRevenue === 'number' &&
    !Number.isNaN(cell.actualRevenue) &&
    cell.actualRevenue > 0
      ? cell.actualRevenue
      : null;
  const duration =
    typeof cell.actualDuration === 'number' &&
    !Number.isNaN(cell.actualDuration) &&
    cell.actualDuration > 0
      ? cell.actualDuration
      : null;
  return { revenue, duration, hasAny: revenue !== null || duration !== null };
}

export interface BoardBookingItem {
  kind: 'booking';
  key: string;
  startSlotIdx: number;
  endSlotIdx: number;
  span: number;
  slotLabel: string;
  cell: ScheduleCell;
}

export interface BoardMaintenanceItem {
  kind: 'maintenance';
  key: string;
  startSlotIdx: number;
  endSlotIdx: number;
  span: number;
  slotLabel: string;
  maintenance: MaintenanceBlock;
}

export interface BoardClosedItem {
  kind: 'closed';
  key: string;
  startSlotIdx: number;
  endSlotIdx: number;
  span: number;
  slotLabel: string;
}

export interface BoardIdleGapItem {
  kind: 'idle';
  key: string;
  startHour: number;
  endHour: number;
  hours: number;
}

export type DayBoardItem =
  | BoardBookingItem
  | BoardMaintenanceItem
  | BoardClosedItem
  | BoardIdleGapItem;

export interface DayBoardSummary {
  items: DayBoardItem[];
  bookingCount: number;
  totalHours: number;
}

export interface BuildDayBoardParams {
  timeSlotLabels: string[];
  type: 'streamer' | 'makeup';
  getCellAtSlot: (label: string) => ScheduleCell | undefined;
  getMaintenanceAtSlot: (slotIdx: number) => MaintenanceBlock | undefined;
  /** 日间空闲折叠条起始小时（默认 09:00；若有更早预约则从首条预约起算） */
  daytimeStartHour?: number;
}

function isSameMaintenance(a: MaintenanceBlock, b: MaintenanceBlock): boolean {
  if (a.id && b.id) return a.id === b.id;
  return (
    a.roomId === b.roomId &&
    a.startMinute === b.startMinute &&
    a.endMinute === b.endMinute &&
    a.reason === b.reason
  );
}

/**
 * 将单日按小时/档位展开的排班格聚合为紧凑看板条目列表：
 * - 连续同 bookingId 合并为单张预约卡
 * - 连续同维保块合并为单条维保卡
 * - 连续已关闭时段合并为单条关闭卡
 * - 直播视图在非空日子的条目之间插入轻量空闲折叠条；全天无任何条目时返回空列表
 */
export function buildDayBoardSummary({
  timeSlotLabels,
  type,
  getCellAtSlot,
  getMaintenanceAtSlot,
  daytimeStartHour = 9,
}: BuildDayBoardParams): DayBoardSummary {
  const occupied: Array<BoardBookingItem | BoardMaintenanceItem | BoardClosedItem> = [];
  let bookingCount = 0;
  let totalHours = 0;

  let idx = 0;
  while (idx < timeSlotLabels.length) {
    const label = timeSlotLabels[idx];
    const cell = getCellAtSlot(label);

    if (cell?.bookingId) {
      let endIdx = idx + 1;
      while (endIdx < timeSlotLabels.length) {
        const nextCell = getCellAtSlot(timeSlotLabels[endIdx]);
        if (nextCell?.bookingId === cell.bookingId) {
          endIdx++;
        } else {
          break;
        }
      }
      const span = endIdx - idx;
      occupied.push({
        kind: 'booking',
        key: `booking-${cell.bookingId}-${idx}`,
        startSlotIdx: idx,
        endSlotIdx: endIdx,
        span,
        slotLabel: label,
        cell,
      });
      bookingCount += 1;
      totalHours += span;
      idx = endIdx;
      continue;
    }

    if (cell?.closed) {
      let endIdx = idx + 1;
      while (endIdx < timeSlotLabels.length) {
        const nextCell = getCellAtSlot(timeSlotLabels[endIdx]);
        if (!nextCell?.bookingId && nextCell?.closed) {
          endIdx++;
        } else {
          break;
        }
      }
      occupied.push({
        kind: 'closed',
        key: `closed-${idx}-${endIdx}`,
        startSlotIdx: idx,
        endSlotIdx: endIdx,
        span: endIdx - idx,
        slotLabel: label,
      });
      idx = endIdx;
      continue;
    }

    const maintenance = getMaintenanceAtSlot(idx);
    if (maintenance) {
      let endIdx = idx + 1;
      while (endIdx < timeSlotLabels.length) {
        const nextCell = getCellAtSlot(timeSlotLabels[endIdx]);
        if (nextCell?.bookingId || nextCell?.closed) break;
        const nextMnt = getMaintenanceAtSlot(endIdx);
        if (nextMnt && isSameMaintenance(maintenance, nextMnt)) {
          endIdx++;
        } else {
          break;
        }
      }
      occupied.push({
        kind: 'maintenance',
        key: `maintenance-${maintenance.id ?? idx}-${idx}`,
        startSlotIdx: idx,
        endSlotIdx: endIdx,
        span: endIdx - idx,
        slotLabel: label,
        maintenance,
      });
      idx = endIdx;
      continue;
    }

    idx += 1;
  }

  if (type === 'makeup' || occupied.length === 0) {
    return { items: occupied, bookingCount, totalHours };
  }

  const totalSlots = timeSlotLabels.length;
  const items: DayBoardItem[] = [];
  let cursor = Math.min(daytimeStartHour, occupied[0].startSlotIdx);

  for (const entry of occupied) {
    if (entry.startSlotIdx > cursor) {
      items.push({
        kind: 'idle',
        key: `idle-${cursor}-${entry.startSlotIdx}`,
        startHour: cursor,
        endHour: entry.startSlotIdx,
        hours: entry.startSlotIdx - cursor,
      });
    }
    items.push(entry);
    cursor = Math.max(cursor, entry.endSlotIdx);
  }

  if (cursor < totalSlots) {
    items.push({
      kind: 'idle',
      key: `idle-${cursor}-${totalSlots}`,
      startHour: cursor,
      endHour: totalSlots,
      hours: totalSlots - cursor,
    });
  }

  return { items, bookingCount, totalHours };
}
