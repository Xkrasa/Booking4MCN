import type { PostgresJsDatabase } from '@server/platform';
import { and, eq, inArray, or } from 'drizzle-orm';
import { liveBooking, liveRoom } from '@server/database/schema';
import { ACTIVE_LIVE_BOOKING_STATUSES } from '@shared/booking-status';
import {
  debugRejectMessage,
  debugSlotDistanceMinutes,
  debugSlotOverlapsDaySegment,
  resolveDebugOfflineEvidence,
  resolveDebugSlotPriority,
  type DebugLiveSlotRef,
  type DebugMatchCandidate,
  type DebugOfflineEvidence,
  type DebugSlotPriorityDecision,
} from '@shared/debug-booking';
import { isPlaceholderSphId } from '@shared/live-booking';
import { normalizeRoomName } from '@shared/room-name';
import { getBookingDaySegments, getSurroundingDates } from '@shared/time-interval';
import { isValidDateStr } from '@shared/booking-window';
import type { DebugOccupant } from './debug-occupancy';

/** 取当日全部在册场次（跨午夜含相邻日）所需的最大窗口：档位与场次都在一天之内 */
const FULL_DAY_WINDOW_MINUTES = 24 * 60;

export interface DebugLiveMatchQuery {
  bookingDate: string;
  slotIndex: number;
  sphId?: string | null;
  nickname?: string | null;
}

/** 命中的直播预约（含房间名与与档位的几何关系，供候选选择与线下凭证共用一次查询） */
export interface DebugLiveHit extends DebugLiveSlotRef {
  id: string;
  roomName: string;
  /** 与档期时段**重叠**（左闭右开，端点相接不算） */
  overlaps: boolean;
  /**
   * 与档位的间隔分钟数（重合 0，端点相接 0）。
   * 「重叠」为真时恒为 0；为假时是纯间隔——两者分开表达，避免把「相接」当成占用。
   */
  distanceMinutes: number;
}

export interface DebugMatchOptions {
  /**
   * 命中半径（分钟）。缺省 0 = 只返回与档期**重叠**的直播预约（选房间用）；
   * 传 `FULL_DAY_WINDOW_MINUTES` 可把当日（含跨午夜相邻日）全部在场次纳入（候选 + 线下凭证共用）。
   */
  windowMinutes?: number;
}

/** 一条调试预约的优先快照：线下凭证 + 展示用的线上标识（同一次查询得到） */
export interface StreamerPrioritySnapshot extends DebugOfflineEvidence {
  /** true = 线上（系统内无临近在册直播预约）、false = 线下（搜得到） */
  onlineStreamer: boolean;
}

/** 单次查库同时产出的匹配结果：同时段候选直播间 + 全天最小距离优先快照 */
export interface DebugLiveMatchResult {
  candidates: DebugMatchCandidate[];
  priority: StreamerPrioritySnapshot;
}

export interface DebugSlotVerdict {
  decision: DebugSlotPriorityDecision;
  occupant: DebugOccupant;
  occupantSnapshot: StreamerPrioritySnapshot;
  /** 给人看的一句话——`bump` 与三种 reject 各自一句，与判定同源 */
  message: string;
}

/** 挤占成立时的说明（与 `debugRejectMessage` 对称，放在同一处便于对照改写） */
export const DEBUG_SLOT_BUMP_CONFIRM_MESSAGE =
  '该档期已被占用，但本次为线下主播优先，提交后将取代对方的预约';

/**
 * 调试档期与直播预约的匹配（ADR-0022 决策 2/3 & ADR-0024 线下凭证唯一深模块）。
 *
 * 一次 `live_booking LEFT JOIN live_room` 查询同时给出三件事：
 * 1. 候选直播间（`candidates`，带 `roomName` 与跨午夜段）；
 * 2. 到档位的最小间隔与线下凭证快照（`priority`）；
 * 3. 与 `occupant` 的实时撞档裁决（`adjudicateDebugSlot`）。
 *
 * 口径要点：
 * - 主播匹配是「SphID 精确 **或** 昵称精确」；
 * - **占位 SPH ID 必须先归零**：新人试播的 `streamer_sph_id` 是 `TRIAL`，
 *   参与匹配会把当天所有新人试播当成同一个主播；
 * - 跨午夜：把每场直播拆成按日的区段，逐段与档位比较（前一日跨入的段也能命中）。
 */
export async function findMatchingLiveBookings(
  db: PostgresJsDatabase,
  query: DebugLiveMatchQuery,
  options: DebugMatchOptions = {},
): Promise<DebugLiveHit[]> {
  if (!isValidDateStr(query.bookingDate ?? '')) return [];

  const nickname = (query.nickname ?? '').trim();
  const sphId = isPlaceholderSphId(query.sphId)
    ? ''
    : (query.sphId ?? '').trim();
  if (!sphId && !nickname) return [];

  const rows = await db
    .select({
      id: liveBooking.id,
      bookingDate: liveBooking.bookingDate,
      startHour: liveBooking.startHour,
      endHour: liveBooking.endHour,
      roomName: liveRoom.name,
    })
    .from(liveBooking)
    .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
    .where(
      and(
        // 跨午夜：档期当日之外，前一日/后一日的直播预约都可能与之重叠
        inArray(liveBooking.bookingDate, getSurroundingDates(query.bookingDate)),
        inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        // 主播身份：ID 命中或昵称命中（两者都只是「同一个主播」的近似键）
        sphId && nickname
          ? or(
              eq(liveBooking.streamerSphId, sphId),
              eq(liveBooking.streamerNickname, nickname),
            )
          : sphId
            ? eq(liveBooking.streamerSphId, sphId)
            : eq(liveBooking.streamerNickname, nickname),
      ),
    );

  const windowMinutes = options.windowMinutes ?? 0;
  const hits: DebugLiveHit[] = [];
  for (const row of rows) {
    const ref: DebugLiveSlotRef = {
      bookingDate: row.bookingDate,
      startHour: row.startHour,
      endHour: row.endHour,
    };
    const distance = debugSlotDistanceMinutes({
      slotIndex: query.slotIndex,
      slotDate: query.bookingDate,
      liveBookings: [ref],
    });
    if (distance === null) continue;
    if (distance > windowMinutes) continue;
    const rawRoom = (row.roomName ?? '').trim();
    hits.push({
      id: row.id,
      roomName: (rawRoom ? normalizeRoomName(rawRoom) : '') || '未命名直播间',
      ...ref,
      overlaps: distance === 0 && overlapsDaySegments(ref, query),
      distanceMinutes: distance,
    });
  }

  // 稳定顺序：日期升序 → 开播小时升序（前端默认选中项与「只有一个就自动关联」的前提）
  hits.sort(
    (a, b) =>
      a.bookingDate.localeCompare(b.bookingDate) || a.startHour - b.startHour,
  );
  return hits;
}

/**
 * 一次 `live_booking` 查询同时产出同时段候选直播间与全天优先快照。
 * 创建与预览共用本入口，避免候选查询与线下凭证各自查库。
 */
export async function resolveDebugLiveMatch(
  db: PostgresJsDatabase,
  query: DebugLiveMatchQuery,
): Promise<DebugLiveMatchResult> {
  const hits = await findMatchingLiveBookings(db, query, {
    windowMinutes: FULL_DAY_WINDOW_MINUTES,
  });
  const candidates: DebugMatchCandidate[] = hits
    .filter((hit) => hit.overlaps)
    .map((hit) => ({
      id: hit.id,
      bookingDate: hit.bookingDate,
      startHour: hit.startHour,
      endHour: hit.endHour,
      roomName: hit.roomName,
    }));
  const distanceMinutes =
    hits.length > 0 ? Math.min(...hits.map((hit) => hit.distanceMinutes)) : null;
  const evidence = resolveDebugOfflineEvidence({ distanceMinutes });
  return {
    candidates,
    priority: {
      ...evidence,
      onlineStreamer: !evidence.offline,
    },
  };
}

/** 按单次查询组装一条调试预约的优先快照（供占用方实时重算使用） */
export async function resolveStreamerPrioritySnapshot(
  db: PostgresJsDatabase,
  query: DebugLiveMatchQuery,
): Promise<StreamerPrioritySnapshot> {
  const match = await resolveDebugLiveMatch(db, query);
  return match.priority;
}

/**
 * 调试档期撞档裁决（ADR-0022 决策 3 / ADR-0024）：
 * - 档位空闲 → 返回 `null`（调用方直接占住）；
 * - 有占用 → 实时算占用方的线下凭证并裁决（不读 `is_online_streamer` 展示快照）。
 * 创建与预览共用同一份判定，保证「预览说能挤占」与「提交时真能挤占」完全同源。
 */
export async function adjudicateDebugSlot(
  db: PostgresJsDatabase,
  input: {
    incoming: StreamerPrioritySnapshot;
    occupant: DebugOccupant | null;
  },
): Promise<DebugSlotVerdict | null> {
  const occupant = input.occupant;
  if (!occupant) return null;

  const occupantSnapshot = await resolveStreamerPrioritySnapshot(db, {
    bookingDate: occupant.bookingDate,
    slotIndex: occupant.slotIndex,
    sphId: occupant.streamerSphId,
    nickname: occupant.streamerNickname,
  });
  const decision = resolveDebugSlotPriority({
    incoming: input.incoming,
    occupant: occupantSnapshot,
  });

  return {
    decision,
    occupant,
    occupantSnapshot,
    message:
      decision === 'bump'
        ? DEBUG_SLOT_BUMP_CONFIRM_MESSAGE
        : debugRejectMessage(decision),
  };
}

/** 只关心「有没有重叠」的调用方（失效通报、确认兜底的判据）用这个 */
export async function findOverlappingLiveBooking(
  db: PostgresJsDatabase,
  query: DebugLiveMatchQuery,
): Promise<DebugLiveHit | null> {
  const [first] = await findMatchingLiveBookings(db, query);
  return first ?? null;
}

/**
 * 段与档位是否真的相交（端点相接不算）：距离为 0 也可能只是「刚好接上」。
 * 复用 `shared/debug-booking` 的重叠判定，不在这里写第二份半开区间算术。
 */
function overlapsDaySegments(
  live: DebugLiveSlotRef,
  query: DebugLiveMatchQuery,
): boolean {
  const segments = getBookingDaySegments(
    live.bookingDate,
    live.startHour,
    live.endHour,
  );
  return segments.some((segment) =>
    debugSlotOverlapsDaySegment(
      query.slotIndex,
      segment.date,
      query.bookingDate,
      segment.startMinute,
      segment.endMinute,
    ),
  );
}

/**
 * 该主播在指定日期是否为**新人主播**（CONTEXT.md：以「试播」形式开播）。
 * 判定：当日存在非终态的 trial（新人试播）直播预约，按昵称匹配
 * （新人的 `streamer_sph_id` 是占位值，不能作为身份）。
 */
export async function isNewbieStreamerOnDate(
  db: PostgresJsDatabase,
  bookingDate: string,
  nickname: string,
): Promise<boolean> {
  const key = (nickname ?? '').trim();
  if (!key || !isValidDateStr(bookingDate ?? '')) return false;

  const rows = await db
    .select({ id: liveBooking.id })
    .from(liveBooking)
    .where(
      and(
        eq(liveBooking.bookingDate, bookingDate),
        eq(liveBooking.bookingType, 'trial'),
        eq(liveBooking.streamerNickname, key),
        inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
      ),
    )
    .limit(1);

  return rows.length > 0;
}
