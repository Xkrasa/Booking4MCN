import { BadRequestException, type Logger } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import {
  liveBooking,
  liveRoom,
  makeupBooking,
  makeupRoom,
  streamerScore,
} from '@server/database/schema';
import {
  and,
  asc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import dayjs from 'dayjs';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { MAKEUP_SLOTS, mapAttendanceStatusToVerdict } from '@shared/makeup-booking';
import { resolveBookingStatusFromVerdict } from '@shared/live-attendance';
import {
  getSurroundingDates,
  isBookingOccupyingHour,
} from '@shared/time-interval';
import { normalizeRoomName } from '@shared/room-name';
import { getBeijingDateStr, isValidDateStr } from '@shared/booking-window';
import { BOOKING_TYPE_FALLBACK } from '@shared/booking-type-labels';
import {
  ACTIVE_LIVE_BOOKING_STATUSES,
  ACTIVE_MAKEUP_BOOKING_STATUSES,
} from '@shared/booking-status';
import { getTeamLeaderNames } from '@server/common/roles';
import { OPERATOR_PLACEHOLDER_NAMES } from '@server/common/responsible-operator';
import {
  getMaintenanceBlockHours,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import type {
  ScheduleCell,
  ScheduleResponse,
  ScheduleRoomItem,
  ScheduleRoomsResponse,
  StreamerSearchItem,
  WeeklyScheduleRangeResponse,
} from '@shared/admin-schedule';
import { collectMissingHistoricalRoomIds } from '@shared/resource';

type ScoreInfo = {
  nickname: string;
  compositeScore: number;
  monthlyRevenue: number;
};

export interface StreamerAttendanceStatusEntry {
  status: 'normal' | 'late' | 'breach';
  reason: string;
  /** 管理员人工标注的考勤原因（#15，未标注为 null） */
  attendanceReason: string | null;
}

export interface ScheduleGridQueryDeps {
  db: PostgresJsDatabase;
  externalStreamer: ExternalStreamerService;
  maintenance: RoomMaintenanceService;
  logger: Logger;
}

/** 组名匹配组长名单（如「陈十组」→ 陈十），未匹配返回 null */
export function resolveGroupLeader(groupName: string | null): string | null {
  if (!groupName) return null;
  const leader = getTeamLeaderNames().find((name) => groupName.includes(name));
  return leader ?? null;
}

function buildEmptyStreamerSlots(): Array<{ label: string; bookings: ScheduleCell[] }> {
  const slots: Array<{ label: string; bookings: ScheduleCell[] }> = [];
  for (let h = 0; h < 24; h++) {
    slots.push({
      label: `${String(h).padStart(2, '0')}:00`,
      bookings: [],
    });
  }
  return slots;
}

/** 主播搜索：当前周全部直播间内，按昵称模糊包含 / SphID 精确查主播的直播预约 */
export async function searchStreamerBookingsQuery(
  db: PostgresJsDatabase,
  weekStart: string | undefined,
  keyword: string | undefined,
): Promise<StreamerSearchItem[]> {
  const kw = (keyword ?? '').trim();
  if (!kw) return [];
  if (
    !weekStart ||
    !isValidDateStr(weekStart) ||
    dayjs(weekStart).format('YYYY-MM-DD') !== weekStart
  ) {
    throw new BadRequestException('weekStart 参数缺失或非法日期');
  }
  const escapedKeyword = kw.replace(/([%_\\])/g, '\\$1');
  const weekEnd = dayjs(weekStart).add(7, 'day').format('YYYY-MM-DD');
  const rows = await db
    .select({
      bookingId: liveBooking.id,
      roomId: liveBooking.roomId,
      roomName: liveRoom.name,
      bookingDate: liveBooking.bookingDate,
      startHour: liveBooking.startHour,
      endHour: liveBooking.endHour,
      streamerNickname: liveBooking.streamerNickname,
      streamerSphId: liveBooking.streamerSphId,
      status: liveBooking.status,
    })
    .from(liveBooking)
    .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
    .where(
      and(
        gte(liveBooking.bookingDate, weekStart),
        lt(liveBooking.bookingDate, weekEnd),
        inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        or(
          ilike(liveBooking.streamerNickname, `%${escapedKeyword}%`),
          eq(liveBooking.streamerSphId, kw),
        ),
      ),
    )
    .orderBy(asc(liveBooking.bookingDate), asc(liveBooking.startHour))
    .limit(500);
  return rows.map((row: typeof rows[number]) => ({
    ...row,
    roomName: row.roomName ?? '未知直播间',
  }));
}

function formatScheduleRoomItem(
  row: { id: string; name: string; tags?: string[] | null },
  type: 'streamer' | 'makeup',
  active = true,
): ScheduleRoomItem {
  const name = type === 'streamer' ? normalizeRoomName(row.name) : row.name;
  const tags = Array.isArray(row.tags) && row.tags.length > 0 ? row.tags : undefined;
  return {
    id: row.id,
    name,
    ...(active ? {} : { active: false }),
    ...(tags ? { tags } : {}),
  };
}

/**
 * 房间下拉：默认仅返回启用中的房间；传入 weekStart 时按 ADR-0011 额外并入该周
 * 有在册预约或维保记录的已停用房间，支持历史周排班回看。
 */
export async function listScheduleRoomsQuery(
  db: PostgresJsDatabase,
  type: 'streamer' | 'makeup',
  options?: { weekStart?: string; maintenance?: RoomMaintenanceService },
): Promise<ScheduleRoomsResponse> {
  const table = type === 'makeup' ? makeupRoom : liveRoom;
  const rows = await db
    .select({ id: table.id, name: table.name, tags: table.tags })
    .from(table)
    .where(and(eq(table.active, true), isNull(table.deletedAt)))
    .orderBy(table.sortOrder);
  const rooms: ScheduleRoomItem[] = rows.map((r) => formatScheduleRoomItem(r, type, true));

  const weekStart = options?.weekStart?.trim();
  if (!weekStart || !isValidDateStr(weekStart)) {
    return { rooms };
  }

  const baseTime = new Date(`${weekStart}T00:00:00Z`).getTime();
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    dates.push(new Date(baseTime + i * 86400000).toISOString().slice(0, 10));
  }
  const activeIds = new Set(rooms.map((r) => r.id));

  const bookingDates =
    type === 'streamer' ? [getSurroundingDates(dates[0])[0], ...dates] : dates;
  const bookingRowsPromise =
    type === 'streamer'
      ? db
          .select({ roomId: liveBooking.roomId })
          .from(liveBooking)
          .where(
            and(
              inArray(liveBooking.bookingDate, bookingDates),
              inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
            ),
          )
      : db
          .select({ roomId: makeupBooking.roomId })
          .from(makeupBooking)
          .where(
            and(
              inArray(makeupBooking.bookingDate, bookingDates),
              inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
            ),
          );

  const maintenancePromise = options?.maintenance
    ? options.maintenance.getBlocksForDates(dates).catch(() => ({} as Record<string, MaintenanceBlock[]>))
    : Promise.resolve({} as Record<string, MaintenanceBlock[]>);

  const [bookingRows, maintenanceByDate] = await Promise.all([
    bookingRowsPromise,
    maintenancePromise,
  ]);

  const maintenanceBlocks = Object.values(maintenanceByDate).flat();
  const missingIds = collectMissingHistoricalRoomIds(
    activeIds,
    bookingRows.map((b) => b.roomId),
    maintenanceBlocks,
    type === 'makeup' ? 'makeup' : 'live',
  );

  if (missingIds.length > 0) {
    const extraRows = await db
      .select({ id: table.id, name: table.name, tags: table.tags })
      .from(table)
      .where(inArray(table.id, missingIds))
      .orderBy(table.sortOrder);
    for (const r of extraRows) {
      rooms.push(formatScheduleRoomItem(r, type, false));
    }
  }

  return { rooms };
}

/** 批量查询并计算主播的履约状态（正常绿灯 / 迟到黄灯 / 违约红灯） */
export async function getStreamerStatusMapQuery(
  db: PostgresJsDatabase,
  bookingIds: string[],
  dates: string[],
  isMakeup = false,
): Promise<Map<string, StreamerAttendanceStatusEntry>> {
  const statusMap = new Map<string, StreamerAttendanceStatusEntry>();
  if (bookingIds.length === 0) {
    return statusMap;
  }

  // 1. 批量查询当场考勤记录（顺带取管理员人工原因 #15；reason 列为本轮新增，
  //    不在 codegen 生成物里，两域统一走 raw SQL，不经过 drizzle 列定义）
  const currentVerdicts = new Map<string, string>();
  const attendanceReasons = new Map<string, string>();
  try {
    if (isMakeup) {
      const dateList = Array.isArray(dates) ? dates : [dates];
      const rows = (await db.execute(sql`
        SELECT booking_id, verdict, reason FROM makeup_attendance
        WHERE booking_date IN (${sql.join(
          dateList.map((d) => sql`${d}`),
          sql`, `,
        )})
      `)) as unknown as Array<{
        booking_id: string;
        verdict: string;
        reason: string | null;
      }>;
      for (const r of rows) {
        currentVerdicts.set(r.booking_id, r.verdict);
        if (r.reason) attendanceReasons.set(r.booking_id, r.reason);
      }

      // 考勤状态双向兜底：读取 makeup_booking.attendance_status
      const bookingRows = (await db.execute(sql`
        SELECT id::text AS booking_id, attendance_status FROM makeup_booking
        WHERE booking_date IN (${sql.join(
          dateList.map((d) => sql`${d}`),
          sql`, `,
        )}) AND attendance_status IS NOT NULL
      `)) as unknown as Array<{ booking_id: string; attendance_status: string }>;
      for (const br of bookingRows) {
        if (!currentVerdicts.has(br.booking_id) && br.attendance_status) {
          currentVerdicts.set(
            br.booking_id,
            mapAttendanceStatusToVerdict(br.attendance_status),
          );
        }
      }
    } else {
      // attendance_log.reason 不在 codegen 生成物（server/database/schema.ts）里，
      // 与妆造分支同形走 raw SQL，避免 drizzle select 读不到新列。
      const rows = (await db.execute(sql`
        SELECT booking_id, verdict, reason FROM attendance_log
        WHERE booking_id = ANY(ARRAY[${sql.join(
          bookingIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[])
      `)) as unknown as Array<{
        booking_id: string;
        verdict: string;
        reason: string | null;
      }>;
      for (const r of rows) {
        currentVerdicts.set(r.booking_id, r.verdict);
        if (r.reason) attendanceReasons.set(r.booking_id, r.reason);
      }
    }
  } catch {
    // 考勤表可能暂无数据，安全降级
  }

  // 2. 组合计算状态：仅依据当场考勤判定，不展示主播封禁/历史违约状态
  for (let i = 0; i < bookingIds.length; i++) {
    const bookingId = bookingIds[i];
    statusMap.set(bookingId, {
      ...resolveBookingStatusFromVerdict(currentVerdicts.get(bookingId)),
      attendanceReason: attendanceReasons.get(bookingId) ?? null,
    });
  }

  return statusMap;
}

/** 范围维保聚合：复用 RoomMaintenanceService 一次 SQL 查出并按日三段裁剪 */
async function getMaintenanceByDateQuery(
  deps: ScheduleGridQueryDeps,
  dates: string[],
  type: 'streamer' | 'makeup',
): Promise<{
  blocks: Record<string, MaintenanceBlock[]>;
  degraded: boolean;
}> {
  void type;
  try {
    const blocks = await deps.maintenance.getBlocksForDates(dates);
    return { blocks, degraded: false };
  } catch (e) {
    const emptyBlocks: Record<string, MaintenanceBlock[]> = {};
    for (const d of dates) emptyBlocks[d] = [];
    deps.logger.warn(
      `周维保聚合查询异常（已降级为空）：${e instanceof Error ? e.message : String(e)}`,
    );
    return { blocks: emptyBlocks, degraded: true };
  }
}

/**
 * 范围版直播排班：主库 1 次预约读 + 1 次维保读 + 数仓 1 次范围聚合，
 * 按 (房间, 日期) 组装各日格子。单日路径 = range([date])，行为与旧实现一致。
 */
async function getStreamerScheduleRangeQuery(
  deps: ScheduleGridQueryDeps,
  dates: string[],
  roomIds?: string[],
  preloadedMaintenance?: Record<string, MaintenanceBlock[]>,
): Promise<{
  dailySchedule: Record<string, ScheduleResponse>;
  metricsDegraded: boolean;
}> {
  // 行 = 启用中房间 ∪ 范围内有在册预约或维保记录的房间（ADR-0011 历史保真：停用房间不从历史视图消失）
  const roomCondition = and(
    eq(liveRoom.active, true),
    isNull(liveRoom.deletedAt),
    roomIds && roomIds.length > 0 ? inArray(liveRoom.id, roomIds) : undefined,
  );
  const rawRooms = await deps.db
    .select({ id: liveRoom.id, name: liveRoom.name, tags: liveRoom.tags })
    .from(liveRoom)
    .where(roomCondition)
    .orderBy(liveRoom.sortOrder);
  const rooms: ScheduleRoomItem[] = rawRooms.map((r) =>
    formatScheduleRoomItem(r, 'streamer', true),
  );

  // 跨午夜：首日的跨午夜预约落在前一日（dates[0] 的 prev），与单日路径同口径
  const [prevDate] = getSurroundingDates(dates[0]);
  const [bookings, maintenanceBlocksByDate] = await Promise.all([
    deps.db
      .select({
        id: liveBooking.id,
        roomId: liveBooking.roomId,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
        streamerSphId: liveBooking.streamerSphId,
        operatorName: liveBooking.operatorName,
        currentOperator: streamerScore.operator,
        status: liveBooking.status,
        bookingType: liveBooking.bookingType,
        bookedBy: liveBooking.bookedBy,
        compositeScore: streamerScore.compositeScore,
        monthlyRevenue: streamerScore.monthlyRevenue,
      })
      .from(liveBooking)
      .leftJoin(streamerScore, eq(liveBooking.streamerSphId, streamerScore.sphId))
      .where(
        and(
          inArray(liveBooking.bookingDate, [prevDate, ...dates]),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
          // 房间下推：只选一间时不该读全房间的预约，也不该为无关房间的主播查数仓
          roomIds && roomIds.length > 0
            ? inArray(liveBooking.roomId, roomIds)
            : undefined,
        ),
      ),
    preloadedMaintenance
      ? Promise.resolve(preloadedMaintenance)
      : deps.maintenance
          .getBlocksForDates(dates)
          .catch(() => ({} as Record<string, MaintenanceBlock[]>)),
  ]);

  // 补齐已停用/软删但该范围内仍有历史预约或维保记录的房间行（仅在真正缺失时才补查）
  const activeRoomIdSet = new Set(rooms.map((r) => r.id));
  const requestedRoomSet = roomIds && roomIds.length > 0 ? new Set(roomIds) : null;
  const scopedMaintenanceBlocks = Object.values(maintenanceBlocksByDate)
    .flat()
    .filter((b) => !requestedRoomSet || requestedRoomSet.has(b.roomId));
  const missingRoomIds = collectMissingHistoricalRoomIds(
    activeRoomIdSet,
    bookings.map((b) => b.roomId),
    scopedMaintenanceBlocks,
    'live',
  );
  if (missingRoomIds.length > 0) {
    const extraRooms = await deps.db
      .select({ id: liveRoom.id, name: liveRoom.name, tags: liveRoom.tags })
      .from(liveRoom)
      .where(inArray(liveRoom.id, missingRoomIds))
      .orderBy(liveRoom.sortOrder);
    for (const r of extraRooms) {
      rooms.push(formatScheduleRoomItem(r, 'streamer', false));
    }
  }

  if (rooms.length === 0) {
    return {
      dailySchedule: Object.fromEntries(
        dates.map((d) => [d, { rooms: [], timeSlots: buildEmptyStreamerSlots() }]),
      ),
      metricsDegraded: false,
    };
  }

  // 管理员关闭/维保的时段（当日不可预约，复用 RoomMaintenanceService 跨日裁剪结果）
  const closedHourMap = new Map<string, Set<number>>();
  for (const d of dates) {
    for (const block of maintenanceBlocksByDate[d] ?? []) {
      if (block.roomType !== 'live') continue;
      const key = `${block.roomId}|${d}`;
      const set = closedHourMap.get(key) ?? new Set<number>();
      for (const h of getMaintenanceBlockHours(block)) {
        set.add(h);
      }
      closedHourMap.set(key, set);
    }
  }

  // 排班实播流水/时长（范围一次聚合）+ 运营组名 + 主播履约三色灯状态（批量查询，避免 N+1）
  const sphIds = [
    ...new Set(bookings.map((b) => b.streamerSphId).filter(Boolean)),
  ];
  const bookingIds = bookings.map((b) => b.id);

  const [metricResult, operatorGroupMap, streamerStatusMap]: [
    { map: Map<string, { revenue: number; duration: number }>; degraded: boolean },
    Map<string, string>,
    Map<string, StreamerAttendanceStatusEntry>,
  ] = await Promise.all([
    sphIds.length
      ? deps.externalStreamer.getRevenueDurationRangeMap(sphIds, dates)
      : Promise.resolve({
          map: new Map<string, { revenue: number; duration: number }>(),
          degraded: false,
        }),
    sphIds.length
      ? deps.externalStreamer.getOperatorGroupMap(sphIds)
      : Promise.resolve(new Map<string, string>()),
    getStreamerStatusMapQuery(deps.db, bookingIds, dates, false),
  ]);
  const metricMap = metricResult.map;

  const result: Record<string, ScheduleResponse> = {};
  for (const date of dates) {
    const timeSlots = [];
    for (let h = 0; h < 24; h++) {
      const cells: ScheduleCell[] = rooms.map((room: typeof rooms[number]) => {
        const booking = bookings.find(
          (b: typeof bookings[number]) =>
            b.roomId === room.id &&
            isBookingOccupyingHour(b.bookingDate, b.startHour, b.endHour, date, h),
        );
        const closed = closedHourMap.get(`${room.id}|${date}`)?.has(h) ?? false;
        if (!booking) {
          return {
            roomId: room.id,
            bookingId: null,
            streamerNickname: null,
            operatorName: null,
            operatorGroup: null,
            compositeScore: null,
            monthlyRevenue: null,
            status: null,
            streamerStatus: null,
            streamerStatusReason: null,
            closed,
          };
        }

        const st = streamerStatusMap.get(booking.id);
        const metric = booking.streamerSphId
          ? metricMap.get(`${booking.streamerSphId}|${date}`)
          : undefined;
        return {
          roomId: room.id,
          bookingId: booking.id,
          streamerNickname: booking.streamerNickname,
          operatorName:
            booking.currentOperator &&
            !OPERATOR_PLACEHOLDER_NAMES.has(booking.currentOperator)
              ? booking.currentOperator
              : booking.operatorName,
          operatorGroup: booking.streamerSphId
            ? operatorGroupMap.get(booking.streamerSphId) ?? null
            : null,
          groupLeader: booking.streamerSphId
            ? resolveGroupLeader(
                operatorGroupMap.get(booking.streamerSphId) ?? null,
              )
            : null,
          compositeScore:
            booking.compositeScore !== null
              ? Number(booking.compositeScore)
              : null,
          monthlyRevenue:
            booking.monthlyRevenue !== null
              ? Number(booking.monthlyRevenue)
              : null,
          actualRevenue: booking.streamerSphId ? metric?.revenue ?? 0 : null,
          actualDuration: booking.streamerSphId ? metric?.duration ?? 0 : null,
          streamerStatus: st?.status ?? 'normal',
          streamerStatusReason: st?.reason ?? '履约正常',
          attendanceReason: st?.attendanceReason ?? null,
          startHour: booking.startHour,
          endHour: booking.endHour,
          status: booking.status,
          bookingType: booking.bookingType ?? BOOKING_TYPE_FALLBACK,
          closed,
        };
      });
      timeSlots.push({
        label: `${String(h).padStart(2, '0')}:00`,
        bookings: cells,
      });
    }
    result[date] = { rooms, timeSlots };
  }

  return { dailySchedule: result, metricsDegraded: metricResult.degraded };
}

/** 范围版妆造排班：主库 1 次预约读 + 1 次评分/状态批量查，按 (房间, 日期) 组装各日格子 */
async function getMakeupScheduleRangeQuery(
  deps: ScheduleGridQueryDeps,
  dates: string[],
  roomIds?: string[],
  preloadedMaintenance?: Record<string, MaintenanceBlock[]>,
): Promise<Record<string, ScheduleResponse>> {
  // 行 = 启用中化妆间 ∪ 范围内有在册预约或维保记录的化妆间（ADR-0011 历史保真）
  const roomCondition = and(
    eq(makeupRoom.active, true),
    isNull(makeupRoom.deletedAt),
    roomIds && roomIds.length > 0 ? inArray(makeupRoom.id, roomIds) : undefined,
  );
  const rawRooms = await deps.db
    .select({ id: makeupRoom.id, name: makeupRoom.name, tags: makeupRoom.tags })
    .from(makeupRoom)
    .where(roomCondition)
    .orderBy(makeupRoom.sortOrder);
  const rooms: ScheduleRoomItem[] = rawRooms.map((r) =>
    formatScheduleRoomItem(r, 'makeup', true),
  );

  const [bookings, maintenanceBlocksByDate] = await Promise.all([
    deps.db
      .select({
        id: makeupBooking.id,
        roomId: makeupBooking.roomId,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        artistName: makeupBooking.artistName,
        associatedSphId: makeupBooking.associatedSphId,
        associatedNickname: makeupBooking.associatedNickname,
        operatorName: makeupBooking.operatorName,
        status: makeupBooking.status,
        bookingType: makeupBooking.bookingType,
        bookedBy: makeupBooking.bookedBy,
        makeupEffectImage: makeupBooking.makeupEffectImage,
        onscreenImage: makeupBooking.onscreenImage,
        attendanceStatus: makeupBooking.attendanceStatus,
        makeupEffect: makeupBooking.makeupEffect,
      })
      .from(makeupBooking)
      .where(
        and(
          inArray(makeupBooking.bookingDate, dates),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
          // 房间下推（与直播域同口径）
          roomIds && roomIds.length > 0
            ? inArray(makeupBooking.roomId, roomIds)
            : undefined,
        ),
      ),
    preloadedMaintenance
      ? Promise.resolve(preloadedMaintenance)
      : deps.maintenance
          ?.getBlocksForDates(dates)
          .catch(() => ({} as Record<string, MaintenanceBlock[]>)) ??
        Promise.resolve({} as Record<string, MaintenanceBlock[]>),
  ]);

  const activeMakeupRoomIds = new Set(rooms.map((r) => r.id));
  const requestedRoomSet = roomIds && roomIds.length > 0 ? new Set(roomIds) : null;
  const scopedMaintenanceBlocks = Object.values(maintenanceBlocksByDate)
    .flat()
    .filter((b) => !requestedRoomSet || requestedRoomSet.has(b.roomId));
  const missingMakeupRoomIds = collectMissingHistoricalRoomIds(
    activeMakeupRoomIds,
    bookings.map((b) => b.roomId),
    scopedMaintenanceBlocks,
    'makeup',
  );
  if (missingMakeupRoomIds.length > 0) {
    const extraRooms = await deps.db
      .select({ id: makeupRoom.id, name: makeupRoom.name, tags: makeupRoom.tags })
      .from(makeupRoom)
      .where(inArray(makeupRoom.id, missingMakeupRoomIds))
      .orderBy(makeupRoom.sortOrder);
    for (const r of extraRooms) {
      rooms.push(formatScheduleRoomItem(r, 'makeup', false));
    }
  }

  if (rooms.length === 0) {
    return Object.fromEntries(
      dates.map((d) => [
        d,
        {
          rooms: [] as ScheduleRoomItem[],
          timeSlots: MAKEUP_SLOTS.map((s) => ({ label: s.name, bookings: [] })),
        },
      ]),
    );
  }

  const sphIds = [
    ...new Set(bookings.map((b) => b.associatedSphId).filter(Boolean)),
  ];
  const bookingIds = bookings.map((b) => b.id);

  const [scoreRows, operatorGroupMap, streamerStatusMap] = await Promise.all([
    sphIds.length > 0
      ? deps.db
          .select({
            sphId: streamerScore.sphId,
            nickname: streamerScore.nickname,
            operator: streamerScore.operator,
            compositeScore: streamerScore.compositeScore,
            monthlyRevenue: streamerScore.monthlyRevenue,
          })
          .from(streamerScore)
          .where(inArray(streamerScore.sphId, sphIds))
      : Promise.resolve([]),
    sphIds.length > 0
      ? deps.externalStreamer.getOperatorGroupMap(sphIds)
      : Promise.resolve(new Map<string, string>()),
    getStreamerStatusMapQuery(deps.db, bookingIds, dates, true),
  ]);
  const currentOperatorMap = new Map<string, string>(
    scoreRows
      .filter(
        (s: typeof scoreRows[number]) =>
          s.operator && !OPERATOR_PLACEHOLDER_NAMES.has(s.operator),
      )
      .map((s: typeof scoreRows[number]) => [s.sphId, s.operator]),
  );
  const scoreMap = new Map<string, ScoreInfo>(
    scoreRows.map((s: typeof scoreRows[number]) => [
      s.sphId,
      {
        nickname: s.nickname,
        compositeScore: Number(s.compositeScore),
        monthlyRevenue: Number(s.monthlyRevenue),
      },
    ]),
  );

  const result: Record<string, ScheduleResponse> = {};
  for (const date of dates) {
    const timeSlots = MAKEUP_SLOTS.map((slot) => {
      const cells: ScheduleCell[] = rooms.map((room: typeof rooms[number]) => {
        const booking = bookings.find(
          (b: typeof bookings[number]) =>
            b.roomId === room.id &&
            b.bookingDate === date &&
            b.slotIndex === slot.index,
        );
        if (!booking) {
          return {
            roomId: room.id,
            bookingId: null,
            streamerNickname: null,
            operatorName: null,
            operatorGroup: null,
            compositeScore: null,
            monthlyRevenue: null,
            actualRevenue: null,
            actualDuration: null,
            startHour: null,
            endHour: null,
            status: null,
            streamerStatus: null,
            streamerStatusReason: null,
            associatedStreamer: null,
            bookingType: null,
            makeupEffectImage: null,
            onscreenImage: null,
          };
        }

        const score = scoreMap.get(booking.associatedSphId);
        // 关联主播名称优先取预约时手动填写的昵称（新人/短视频无后台数据，
        // 仅靠此处回显，否则会被误显示为「待关联」），兜底再取评分表昵称
        const associatedStreamer =
          booking.associatedNickname?.trim() || (score ? score.nickname : '') || null;
        const st = streamerStatusMap.get(booking.id);
        return {
          roomId: room.id,
          bookingId: booking.id,
          streamerNickname: booking.artistName,
          operatorName:
            (booking.associatedSphId
              ? currentOperatorMap.get(booking.associatedSphId)
              : undefined) ?? booking.operatorName,
          operatorGroup: booking.associatedSphId
            ? operatorGroupMap.get(booking.associatedSphId) ?? null
            : null,
          groupLeader: booking.associatedSphId
            ? resolveGroupLeader(
                operatorGroupMap.get(booking.associatedSphId) ?? null,
              )
            : null,
          compositeScore: score ? score.compositeScore : null,
          monthlyRevenue: score ? score.monthlyRevenue : null,
          actualRevenue: null,
          actualDuration: null,
          // 化妆间按档位（slotIndex）排班，不参与跨时段卡片合并
          startHour: null,
          endHour: null,
          status: booking.status,
          streamerStatus: st?.status ?? 'normal',
          streamerStatusReason: st?.reason ?? '履约正常',
          attendanceReason: st?.attendanceReason ?? null,
          associatedStreamer,
          bookingType: booking.bookingType,
          makeupEffectImage: booking.makeupEffectImage,
          onscreenImage: booking.onscreenImage,
          attendanceStatus: booking.attendanceStatus ?? null,
          makeupEffect: booking.makeupEffect ?? null,
        };
      });
      return { label: slot.name, bookings: cells };
    });
    result[date] = { rooms, timeSlots };
  }

  return result;
}

/** 单日排班网格（复用范围实现） */
export async function getDailyScheduleQuery(
  deps: ScheduleGridQueryDeps,
  date: string | undefined,
  type: 'streamer' | 'makeup',
  roomIds?: string[],
): Promise<ScheduleResponse> {
  const queryDate = date ?? getBeijingDateStr();
  if (type === 'makeup') {
    const map = await getMakeupScheduleRangeQuery(deps, [queryDate], roomIds);
    return map[queryDate];
  }
  const { dailySchedule } = await getStreamerScheduleRangeQuery(
    deps,
    [queryDate],
    roomIds,
  );
  return dailySchedule[queryDate];
}

/** 周聚合接口：主库 1 次范围读 + 数仓 1 次范围聚合，替代逐日扇出 */
export async function getWeeklyScheduleQuery(
  deps: ScheduleGridQueryDeps,
  startDate: string | undefined,
  type: 'streamer' | 'makeup',
  roomIds?: string[],
): Promise<WeeklyScheduleRangeResponse> {
  const baseDate = startDate ?? getBeijingDateStr();
  const baseTime = new Date(`${baseDate}T00:00:00Z`).getTime();
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    dates.push(new Date(baseTime + i * 86400000).toISOString().slice(0, 10));
  }

  const { blocks: maintenanceByDate, degraded: maintenanceDegraded } =
    await getMaintenanceByDateQuery(deps, dates, type);
  const streamerResult =
    type === 'streamer'
      ? await getStreamerScheduleRangeQuery(deps, dates, roomIds, maintenanceByDate)
      : null;
  const dailySchedule: Record<string, ScheduleResponse> =
    streamerResult?.dailySchedule ??
    (await getMakeupScheduleRangeQuery(deps, dates, roomIds, maintenanceByDate));

  return {
    startDate: baseDate,
    dates,
    dailySchedule,
    maintenanceByDate,
    degraded: {
      metrics: streamerResult?.metricsDegraded ?? false,
      maintenance: maintenanceDegraded,
    },
  };
}
