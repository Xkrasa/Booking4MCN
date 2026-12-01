import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { debugBooking } from '@server/database/schema';
import { ACTIVE_DEBUG_BOOKING_STATUSES } from '@shared/booking-status';
import { getBeijingDateStr, isValidDateStr } from '@shared/booking-window';
import {
  DEBUG_SLOTS,
  getDebugSlotEndMs,
  isDebugBookingEnded,
  isDebugConfirmationOverdue,
  isDebugSlotStarted,
  isDebugWorkingDay,
  resolveDebugOnDuty,
  type AwaitingConfirmationItem,
  type AwaitingConfirmationResponse,
  type DebugScheduleResponse,
  type DebugScheduleSlot,
  type DebugSlotOccupant,
  type DebugSlotState,
  type DebugTechnicianSchedule,
  type MyDebugScheduleResponse,
} from '@shared/debug-booking';
import {
  listDebugRoster,
  resolveDebugTechnicianName,
} from '@server/common/staff-registry';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { listDebugSlotOpenings } from './debug-slot-opening';

/**
 * 调试档期的**读模型**（档期板、我的排班与待确认列表）。
 *
 * 为什么外移：这几块是纯读投影（谁在岗、每格什么状态），与创建/取消/确认那套写路径
 * 没有共享状态，却因为历史原因挤在同一个类里，把写路径那个文件顶到了硬上限之上。
 * 依赖只有 db 与维保（查暂停档位），显式传入即可，不引入循环依赖。
 */
export interface DebugBoardDeps {
  db: PostgresJsDatabase;
  maintenance: RoomMaintenanceService;
}

interface DebugBookingRow {
  id: string;
  technicianId: string;
  technicianName: string;
  slotIndex: number;
  streamerNickname: string;
  operatorName: string;
  isOnlineStreamer: boolean | null;
  isNewbie: boolean;
  beforeImage: string | null;
  onsiteImage: string | null;
  feedbackImage: string | null;
  verdict: string | null;
  feedbackGrade: string | null;
}

const BOOKING_COLUMNS = {
  id: debugBooking.id,
  technicianId: debugBooking.technicianId,
  technicianName: debugBooking.technicianName,
  slotIndex: debugBooking.slotIndex,
  streamerNickname: debugBooking.streamerNickname,
  operatorName: debugBooking.operatorName,
  isOnlineStreamer: debugBooking.isOnlineStreamer,
  isNewbie: debugBooking.isNewbie,
  beforeImage: debugBooking.beforeImage,
  onsiteImage: debugBooking.onsiteImage,
  feedbackImage: debugBooking.feedbackImage,
  verdict: debugBooking.verdict,
  feedbackGrade: debugBooking.feedbackGrade,
};

function toOccupant(row: DebugBookingRow): DebugSlotOccupant {
  return {
    id: row.id,
    streamerNickname: row.streamerNickname,
    operatorName: row.operatorName,
    isNewbie: row.isNewbie,
    isOnlineStreamer: row.isOnlineStreamer,
    beforeImage: row.beforeImage,
    onsiteImage: row.onsiteImage,
    feedbackImage: row.feedbackImage,
    verdict: row.verdict as DebugSlotOccupant['verdict'],
    feedbackGrade: row.feedbackGrade as DebugSlotOccupant['feedbackGrade'],
  };
}

function slotKey(technicianId: string, slotIndex: number): string {
  return `${technicianId}:${slotIndex}`;
}

async function buildTechnicianSlots(
  deps: DebugBoardDeps,
  input: {
    date: string;
    technicianId: string;
    workingDay: boolean;
    openedSlots: ReadonlySet<number>;
    occupantMap: Map<string, DebugSlotOccupant>;
    nowMs: number;
  },
): Promise<DebugScheduleSlot[]> {
  const paused = new Set(
    await deps.maintenance.listPausedDebugSlots(input.technicianId, input.date),
  );
  return DEBUG_SLOTS.map((slot) => {
    const key = slotKey(input.technicianId, slot.index);
    const occupant = input.occupantMap.get(key) ?? null;
    return {
      slotIndex: slot.index,
      slotName: slot.name,
      state: resolveSlotState({
        occupant,
        paused: paused.has(slot.index),
        closed: !input.workingDay && !input.openedSlots.has(slot.index),
        started: isDebugSlotStarted(input.date, slot.index, input.nowMs),
      }),
      occupant,
    };
  });
}

/**
 * 调试档期视图：按日期返回「在岗调试师 × 9 档」及其状态。
 *
 * 档位状态优先级：已占用 > 已暂停 > 休息 > 已过 > 可约。
 * 「已占用」优先是为了让总览能看到约了谁；「已暂停」次之，保证管理动作在视图里可见；
 * 「休息」只在周末未加开时出现，排在「已过」之前——让运营一眼看出这不是暂时没单，
 * 而是当天本来就不排班。
 *
 * ## 行 = 默认在岗成员 ∪ 该日已加开成员 ∪ 该日有预约的成员
 *
 * 名册是「**今天**谁在岗」的事实，不该回溯改写「**那天**谁在岗」的历史。若行严格由在岗规则派生，
 * 一名成员被停用后，他在职期间的每一行都会消失——连同当天已占用的格子。而档期板是这个功能的
 * **唯一清理入口**（服务端支持管理员取消已开始/已过的档期），行没了就等于
 * 「出口存在而入口缺失」，会导致历史脏数据无法从界面清理（见 `docs/adr/0011-board-rows-are-on-duty-union-booked.md`）。
 *
 * ⚠️ `serving` 的语义保持为「该日是否默认排班日」（周一至周五）。周末管理员加开后
 * `technicians` 非空但 `serving` 仍为 false；档期板的**渲染门**判行数（见 `DebugSlotBoard.tsx`）。
 */
export async function getDebugSchedule(
  deps: DebugBoardDeps,
  date: string,
): Promise<DebugScheduleResponse> {
  if (!isValidDateStr(date ?? '')) {
    throw new BadRequestException('日期格式无效（应为 YYYY-MM-DD）');
  }

  const workingDay = isDebugWorkingDay(date);
  const roster = listDebugRoster();
  const technicians = resolveDebugOnDuty(date, roster);
  // 加开只对**在职**调试师生效：停用后残留的加开记录不应在档期板上表现为可约档位
  const activeIds = new Set(roster.map((technician) => technician.id));
  const openings = (await listDebugSlotOpenings(deps.db, date)).filter(
    (opening) => activeIds.has(opening.technicianId),
  );

  const rows = (await deps.db
    .select(BOOKING_COLUMNS)
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.bookingDate, date),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    )) as DebugBookingRow[];

  if (technicians.length === 0 && rows.length === 0 && openings.length === 0) {
    return { date, serving: false, technicians: [] };
  }

  const occupantMap = new Map<string, DebugSlotOccupant>();
  /** 补位者的展示名：优先名册（含已停用成员），其次预约行上的快照姓名，最后退回标识本身 */
  const fallbackNames = new Map<string, string>();
  for (const row of rows) {
    occupantMap.set(slotKey(row.technicianId, row.slotIndex), toOccupant(row));
    if (!fallbackNames.has(row.technicianId)) {
      fallbackNames.set(row.technicianId, row.technicianName);
    }
  }

  const openedByTechnician = new Map<string, Set<number>>();
  for (const opening of openings) {
    const slots = openedByTechnician.get(opening.technicianId) ?? new Set();
    slots.add(opening.slotIndex);
    openedByTechnician.set(opening.technicianId, slots);
  }

  const onDutyIds = new Set(technicians.map((technician) => technician.id));
  const extraIds = [
    ...new Set([
      ...rows.map((row) => row.technicianId),
      ...openings.map((opening) => opening.technicianId),
    ]),
  ].filter((technicianId) => !onDutyIds.has(technicianId));
  const extraRows = extraIds.map((technicianId) => ({
    id: technicianId,
    name:
      resolveDebugTechnicianName(technicianId) ??
      fallbackNames.get(technicianId) ??
      technicianId,
  }));

  const scheduleRows = [
    ...technicians.map((technician) => ({
      id: technician.id,
      name: technician.name,
    })),
    ...extraRows,
  ];

  const nowMs = Date.now();
  const schedules: DebugTechnicianSchedule[] = [];
  for (const technician of scheduleRows) {
    schedules.push({
      technicianId: technician.id,
      technicianName: technician.name,
      slots: await buildTechnicianSlots(deps, {
        date,
        technicianId: technician.id,
        workingDay,
        openedSlots: openedByTechnician.get(technician.id) ?? new Set(),
        occupantMap,
        nowMs,
      }),
    });
  }

  return { date, serving: technicians.length > 0, technicians: schedules };
}

/**
 * 调试师本人的排班：只构造自己一行，**不返回同事的预约**。
 *
 * 与档期板不同，休息日即使没有任何加开也返回自己一行（九档全为「休息」），
 * 否则调试师打开页面会误以为「今天没有排班数据」而不是「今天休息」。
 */
export async function getMyDebugTechnicianSchedule(
  deps: DebugBoardDeps,
  date: string,
  technicianId: string,
): Promise<MyDebugScheduleResponse> {
  if (!isValidDateStr(date ?? '')) {
    throw new BadRequestException('日期格式无效（应为 YYYY-MM-DD）');
  }
  const technician = listDebugRoster().find((item) => item.id === technicianId);
  if (!technician) return { date, technician: null };

  const workingDay = isDebugWorkingDay(date);
  const openings = await listDebugSlotOpenings(deps.db, date);
  const openedSlots = new Set(
    openings
      .filter((opening) => opening.technicianId === technicianId)
      .map((opening) => opening.slotIndex),
  );

  const rows = (await deps.db
    .select(BOOKING_COLUMNS)
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.bookingDate, date),
        eq(debugBooking.technicianId, technicianId),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    )) as DebugBookingRow[];

  const occupantMap = new Map<string, DebugSlotOccupant>();
  for (const row of rows) {
    occupantMap.set(slotKey(row.technicianId, row.slotIndex), toOccupant(row));
  }

  return {
    date,
    technician: {
      technicianId: technician.id,
      technicianName: technician.name,
      slots: await buildTechnicianSlots(deps, {
        date,
        technicianId,
        workingDay,
        openedSlots,
        occupantMap,
        nowMs: Date.now(),
      }),
    },
  };
}

function resolveSlotState(input: {
  occupant: DebugSlotOccupant | null;
  paused: boolean;
  closed: boolean;
  started: boolean;
}): DebugSlotState {
  if (input.occupant) return 'booked';
  if (input.closed) return 'closed';
  if (input.paused) return 'suspended';
  if (input.started) return 'past';
  return 'available';
}

/** 待确认列表回看窗口：只扫最近 30 天，避免欠确认的历史无限堆积 */
const AWAITING_CONFIRMATION_LOOKBACK_DAYS = 30;

function awaitingConfirmationWindowStart(now = new Date()): string {
  const shifted = new Date(
    now.getTime() - AWAITING_CONFIRMATION_LOOKBACK_DAYS * 86400000,
  );
  return getBeijingDateStr(shifted);
}

/**
 * 待确认列表（管理端）：档期**已结束**但仍未作出调试确认的记录，超 24 小时的高亮。
 *
 * ⚠️ 只做可见性与提示，**不计爽约、也不触发封禁**——未确认的档期不计爽约、也不产生反馈义务（ADR-0003）。
 * 未结束的档期不进列表：它们只是"还没到确认时点"，不是遗漏。
 */
export async function listDebugAwaitingConfirmation(
  deps: DebugBoardDeps,
): Promise<AwaitingConfirmationResponse> {
  const nowMs = Date.now();
  const rows = await deps.db
    .select({
      id: debugBooking.id,
      bookingDate: debugBooking.bookingDate,
      technicianId: debugBooking.technicianId,
      technicianName: debugBooking.technicianName,
      slotIndex: debugBooking.slotIndex,
      slotName: debugBooking.slotName,
      streamerNickname: debugBooking.streamerNickname,
      operatorName: debugBooking.operatorName,
      isOnlineStreamer: debugBooking.isOnlineStreamer,
    })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.status, 'confirmed'),
        isNull(debugBooking.verdict),
        gte(debugBooking.bookingDate, awaitingConfirmationWindowStart()),
      ),
    )
    .orderBy(asc(debugBooking.bookingDate), asc(debugBooking.slotIndex));

  const items: AwaitingConfirmationItem[] = [];
  for (const row of rows) {
    if (!isDebugBookingEnded(row.bookingDate, row.slotIndex, nowMs)) continue;
    items.push({
      id: row.id,
      bookingDate: row.bookingDate,
      technicianId: row.technicianId,
      technicianName: row.technicianName,
      slotIndex: row.slotIndex,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      operatorName: row.operatorName,
      isOnlineStreamer: row.isOnlineStreamer,
      slotEndMs: getDebugSlotEndMs(row.bookingDate, row.slotIndex),
      overdue: isDebugConfirmationOverdue(
        { bookingDate: row.bookingDate, slotIndex: row.slotIndex, verdict: null },
        nowMs,
      ),
    });
  }

  return {
    items,
    overdueCount: items.filter((item) => item.overdue).length,
  };
}
