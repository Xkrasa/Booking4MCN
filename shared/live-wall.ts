import type { BookingType, LiveBookingStatus } from '@shared/api.interface';
import { absHourOf, durationHours, isBookingOccupyingHour } from '@shared/time-interval';
import { shiftDateStr } from '@shared/booking-window';

/**
 * 直播间大屏的前后端契约与格子判定（纯函数，零数据库依赖）。
 *
 * 边界（2026-11-04 拍板；只看预约见 ADR-0001，画面降级见 ADR-0020，榜单口径见 ADR-0025）：
 * - 格子「此刻被谁占用」**只看预约**，不做真实开播判定。`pending_approval` 视为占用
 *   （与 ADR-0001 一致），因此它出现在格子上而不是被当成空闲。
 * - 真实开播状态（`observed`）与能否播放（`playState`）是**另外两件事**，v1 恒为
 *   `unknown` / `not_integrated`。批次 B 只填这两个字段的真值，不改本文件的结构。
 * - 数仓指标是「主播 × 日期」粒度：同主播同一天多场预约拿到的今日流水/时长是同一个值。
 *   无记录时必须是 `null`，**不允许 `?? 0`**——「没有数据」与「今天还没赚钱」不是一回事。
 */

/** 占用状态：与 `live_booking.status` 同源，不重命名、不并入 observed */
export type LiveWallBookingStatus = Extract<
  LiveBookingStatus,
  'confirmed' | 'pending_approval'
>;

/** 外部源观测到的真实开播状态；v1 无源，恒 `unknown` */
export type LiveWallObservedLive = 'live' | 'offline' | 'unknown';

/** 画面可播放状态；v1 无中继，恒 `not_integrated` */
export type LiveWallPlayState = 'live' | 'unavailable' | 'not_integrated';

export interface LiveWallRoom {
  roomId: string;
  roomName: string;
  floor: string | null;
  sortOrder: number;
  /** 当前小时是否被预约占用；null = 此刻没有预约 */
  bookingStatus: LiveWallBookingStatus | null;
  booking: {
    id: string;
    streamerNickname: string;
    streamerSphId: string;
    operatorName: string;
    startHour: number;
    endHour: number;
    bookingType: BookingType;
  } | null;
  /** 该主播「今天」的数仓指标；null = 数仓无该(主播,日期)记录 */
  todayMetric: { revenue: number | null; duration: number | null } | null;
  /** 本场已播 / 总时长（小时）；无占用时为 null */
  progress: { elapsedHours: number; totalHours: number } | null;
  /** 空闲房间的下一场（今天剩余或次日最近的一场） */
  nextBooking: { date: string; startHour: number; streamerNickname: string } | null;
  observed: {
    live: LiveWallObservedLive;
    at: string | null;
    sourceAt: string | null;
  };
  playState: LiveWallPlayState;
}

export interface LiveWallResponse {
  generatedAt: string;
  /** 服务端口径下「今天」的日期（YYYY-MM-DD） */
  today: string;
  /** 当前北京时间小时（0-23），前端画进度不依赖本机时钟 */
  currentHour: number;
  rooms: LiveWallRoom[];
  degraded: { metrics: boolean };
}

/** 房间行的最小投影（来自 `live_room`） */
export interface LiveWallRoomDescriptor {
  id: string;
  name: string;
  floor: string | null;
  sortOrder: number;
}

/** 预约行的最小投影（来自 `live_booking`，覆盖 today-1 / today / today+1） */
export interface LiveWallBookingDescriptor {
  id: string;
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId: string;
  operatorName: string;
  bookingType: BookingType;
  status: LiveBookingStatus;
}

/** v1 的观测态常量：没有源，就没有任何「真实在播」的事实 */
export const LIVE_WALL_UNOBSERVED: LiveWallRoom['observed'] = {
  live: 'unknown',
  at: null,
  sourceAt: null,
};

/** v1 的播放态常量：没有本机中继 */
export const LIVE_WALL_NOT_INTEGRATED: LiveWallPlayState = 'not_integrated';

/** 参与占用的状态：待审批也占位（ADR-0001） */
function isOccupyingStatus(status: LiveBookingStatus): status is LiveWallBookingStatus {
  return status === 'confirmed' || status === 'pending_approval';
}

function compareRooms(a: LiveWallRoomDescriptor, b: LiveWallRoomDescriptor): number {
  const floorA = a.floor ?? '';
  const floorB = b.floor ?? '';
  if (floorA !== floorB) return floorA.localeCompare(floorB, 'zh-CN', { numeric: true });
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.name.localeCompare(b.name, 'zh-CN');
}

export interface BuildLiveWallInput {
  rooms: LiveWallRoomDescriptor[];
  /** 覆盖 today-1 / today / today+1 的预约（跨午夜需要前一天，下一场可能需要次日） */
  bookings: LiveWallBookingDescriptor[];
  /** 北京时间「今天」 */
  today: string;
  /** 北京时间当前小时（0-23） */
  hour: number;
  /** (sphId) → 今天数仓指标；缺键即「无记录」 */
  todayMetrics: Map<string, { revenue: number | null; duration: number | null }>;
}

/**
 * 房间墙的唯一判定入口：房间 × 预约 × 当前时刻 → 每格的占用、指标、进度、下一场。
 *
 * 确定性：同一房间同一小时若出现两条占用（理论上被占用接缝挡住的脏数据），
 * 取「开始得最晚」的那条，保证同一份输入永远得到同一份输出。
 */
export function buildLiveWallRooms(input: BuildLiveWallInput): LiveWallRoom[] {
  const { rooms, bookings, today, hour, todayMetrics } = input;
  const nowAbs = absHourOf(today, hour);

  const byRoom = new Map<string, LiveWallBookingDescriptor[]>();
  for (const booking of bookings) {
    if (!isOccupyingStatus(booking.status)) continue;
    const list = byRoom.get(booking.roomId);
    if (list) list.push(booking);
    else byRoom.set(booking.roomId, [booking]);
  }

  return [...rooms].sort(compareRooms).map((room) => {
    const candidates = byRoom.get(room.id) ?? [];

    let occupying: LiveWallBookingDescriptor | undefined;
    let occupyingStartAbs = -Infinity;
    let next: LiveWallBookingDescriptor | undefined;
    let nextStartAbs = Infinity;

    for (const b of candidates) {
      const startAbs = absHourOf(b.bookingDate, b.startHour);
      if (isBookingOccupyingHour(b.bookingDate, b.startHour, b.endHour, today, hour)) {
        if (startAbs > occupyingStartAbs) {
          occupying = b;
          occupyingStartAbs = startAbs;
        }
      } else if (startAbs > nowAbs && startAbs < nextStartAbs) {
        next = b;
        nextStartAbs = startAbs;
      }
    }

    if (!occupying) {
      return {
        roomId: room.id,
        roomName: room.name,
        floor: room.floor,
        sortOrder: room.sortOrder,
        bookingStatus: null,
        booking: null,
        todayMetric: null,
        progress: null,
        nextBooking: next
          ? {
              date: next.bookingDate,
              startHour: next.startHour,
              streamerNickname: next.streamerNickname,
            }
          : null,
        observed: LIVE_WALL_UNOBSERVED,
        playState: LIVE_WALL_NOT_INTEGRATED,
      };
    }

    const startedAbs = absHourOf(occupying.bookingDate, occupying.startHour);
    const totalHours = durationHours(occupying.startHour, occupying.endHour);
    const elapsedHours = Math.max(0, Math.min(totalHours, nowAbs - startedAbs));
    const metric = todayMetrics.get(occupying.streamerSphId) ?? null;

    return {
      roomId: room.id,
      roomName: room.name,
      floor: room.floor,
      sortOrder: room.sortOrder,
      bookingStatus: occupying.status as LiveWallBookingStatus,
      booking: {
        id: occupying.id,
        streamerNickname: occupying.streamerNickname,
        streamerSphId: occupying.streamerSphId,
        operatorName: occupying.operatorName,
        startHour: occupying.startHour,
        endHour: occupying.endHour,
        bookingType: occupying.bookingType,
      },
      todayMetric: metric,
      progress: { elapsedHours, totalHours },
      nextBooking: null,
      observed: LIVE_WALL_UNOBSERVED,
      playState: LIVE_WALL_NOT_INTEGRATED,
    };
  });
}

/**
 * 大屏主键查询需要覆盖的日期：前一天（跨午夜占用）+ 今天 + 次日（下一场提示）。
 * 与判定函数分开，是因为服务层要按它一次取完，避免逐房间查询。
 */
export function liveWallBookingDates(today: string): [string, string, string] {
  return [shiftDateStr(today, -1), today, shiftDateStr(today, 1)];
}

/**
 * 单个主播的「本周预约」详情（大屏抽屉与周期榜行内展开共用）。
 *
 * 指标口径：数仓是「主播 × 日期」粒度，因此同一天多场拿到的是同一个值；
 * 合计按日期去重，且**只累加非取消**的日期（取消场次仍列出供事后解释，但不计入合计）。
 */
export interface StreamerWeekDetailResponse {
  weekStart: string;
  weekEnd: string;
  bookings: Array<{
    id: string;
    bookingDate: string;
    roomName: string;
    startHour: number;
    endHour: number;
    operatorName: string;
    status: LiveBookingStatus;
    /** 该主播当天的实播流水（元）；null = 数仓无该(主播,日期)记录 */
    revenue: number | null;
    /** 该主播当天的实播时长（小时）；null 含义同 revenue */
    duration: number | null;
  }>;
  totals: {
    /** 按日期去重的实播流水合计（仅非取消场次） */
    revenue: number;
    /** 按日期去重的实播时长合计（仅非取消场次） */
    duration: number;
    /** 预约时长合计（小时，逐场相加，仅非取消场次） */
    bookedHours: number;
    /** 非取消场次数 */
    count: number;
  };
  degraded: { metrics: boolean };
}

/**
 * 响应体形状守卫。
 *
 * 为什么必须有：会话过期时网关可能返回一段 HTML（登录页 / SPA 外壳）而不是 JSON，
 * axios 不会因此报错，`response.data` 于是变成一个**字符串**。调用方写
 * `data?.rooms.find(...)` 时，`data` 是真值、`rooms` 是 undefined，于是一屏白掉
 * （2026-11-07 线上 `/live-wall` 的 `Cannot read properties of undefined (reading 'find')`）。
 * 在取数层把形状不对的响应转成明确错误，页面才能走「加载失败 + 重试」分支。
 */
export function isLiveWallResponse(value: unknown): value is LiveWallResponse {
  const body = value as Partial<LiveWallResponse> | null;
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray(body.rooms) &&
    typeof body.today === 'string' &&
    typeof body.generatedAt === 'string' &&
    typeof body.currentHour === 'number' &&
    typeof body.degraded === 'object' &&
    body.degraded !== null
  );
}

export function isStreamerWeekDetailResponse(
  value: unknown,
): value is StreamerWeekDetailResponse {
  const body = value as Partial<StreamerWeekDetailResponse> | null;
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray(body.bookings) &&
    typeof body.weekStart === 'string' &&
    typeof body.totals === 'object' &&
    body.totals !== null &&
    typeof body.degraded === 'object' &&
    body.degraded !== null
  );
}

// ── 本周榜单（子页） ────────────────────────────────────────────────

/**
 * 大屏子页「本周榜单」的口径：**第三套榜单**，独立命名、独立响应类型（ADR-0025）。
 *
 * 与「主播周期榜」（`StreamerRankResponse`，全量数仓、绝不折算）不同：范围收窄到本周有
 * 有效预约的主播；与「旧周流水榜」（`WeeklyRevenueRanking`，本周有预约 + 月流水÷4 估算）
 * 不同：不折算。两者都不复用、不参数化——ADR-0021 的被否选项对本榜继续有效。
 */
export type LiveWallWeeklyRankMetric = 'revenue' | 'duration';

export interface LiveWallWeeklyRankItem {
  sphId: string;
  nickname: string;
  rank: number;
  /** 本周实播流水合计（元）；null = 数仓无该主播记录（上榜名单保留，前端显示「—」） */
  revenue: number | null;
  /** 本周实播时长合计（小时）；null 含义同 revenue */
  duration: number | null;
}

export interface LiveWallWeeklyRankResponse {
  metric: LiveWallWeeklyRankMetric;
  /** 统计区间：北京时间自然周（周一 ~ 周日，含端点），服务端自算，不接受区间参数 */
  weekStart: string;
  weekEnd: string;
  /** 本周榜单的范围声明：只含有本周有效预约的主播 */
  scope: 'booked_this_week';
  items: LiveWallWeeklyRankItem[];
  /** 数仓口径时刻（查询发起的北京时间） */
  metricAsOf: string;
  /** 已结算到的日期（含）：早于它的日期视为定稿（数仓 T+1） */
  settledThrough: string;
  /** 区间含今天 → 当日未结算，排名可能变动 */
  isPartial: boolean;
  /**
   * 数仓不可用：items 为空，页面必须显示「数据源不可用」而不是「本周没人预约」。
   * 榜单不做「月流水÷4」折算——投在电视上的榜单，估算值会被当成真排名广播。
   */
  degraded: boolean;
}

/** 上榜名单的最小投影（来自 live_booking 本周有效预约去重） */
export interface WeeklyRankBookedStreamer {
  sphId: string;
  nickname: string;
}

/** 数仓区间聚合行的最小投影（rank 层传入前已按元 / 小时取整） */
export interface WeeklyRankWarehouseRow {
  sphId: string;
  revenue: number;
  duration: number;
}

/** null 在排序里沉到有真实数值的行之后（「没数据」不冒充 0，也不压过 0） */
function compareMetricValue(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function compareSphId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 本周榜单的唯一合成入口：上榜名单 × 数仓区间聚合 → 排好序的榜单项。
 *
 * 规则（全部可单测，服务层不重复实现）：
 * - 上榜名单是唯一的 scope 来源：数仓行里名单外的 sphId 一律丢弃（取数间隙预约被取消的
 *   边界竞态不该把人带上榜）；名单内数仓无记录的人保留在榜、指标为 null。
 * - 排序：按所选指标降序，null 沉底；同值用另一指标破序，再同则按 sphId 破序（确定性）。
 * - 无记录者名单内按 sphId 升序排在有数据者之后。
 * - rank 恒为 1..N 连续序号。
 */
export function buildWeeklyRankItems(
  booked: WeeklyRankBookedStreamer[],
  warehouse: WeeklyRankWarehouseRow[],
  metric: LiveWallWeeklyRankMetric,
): LiveWallWeeklyRankItem[] {
  const nicknameBySphId = new Map<string, string>();
  for (const person of booked) {
    if (!person.sphId || nicknameBySphId.has(person.sphId)) continue;
    nicknameBySphId.set(person.sphId, person.nickname || person.sphId);
  }

  const rowBySphId = new Map<string, WeeklyRankWarehouseRow>();
  for (const row of warehouse) {
    if (!nicknameBySphId.has(row.sphId) || rowBySphId.has(row.sphId)) continue;
    rowBySphId.set(row.sphId, row);
  }

  const measured: LiveWallWeeklyRankItem[] = [];
  const unmeasured: LiveWallWeeklyRankItem[] = [];
  for (const [sphId, nickname] of nicknameBySphId) {
    const row = rowBySphId.get(sphId);
    const item: LiveWallWeeklyRankItem = {
      sphId,
      nickname,
      rank: 0,
      revenue: row ? row.revenue : null,
      duration: row ? row.duration : null,
    };
    (row ? measured : unmeasured).push(item);
  }

  const primary = (item: LiveWallWeeklyRankItem): number | null =>
    metric === 'revenue' ? item.revenue : item.duration;
  const secondary = (item: LiveWallWeeklyRankItem): number | null =>
    metric === 'revenue' ? item.duration : item.revenue;

  measured.sort(
    (a, b) =>
      compareMetricValue(primary(a), primary(b)) ||
      compareMetricValue(secondary(a), secondary(b)) ||
      compareSphId(a.sphId, b.sphId),
  );
  unmeasured.sort((a, b) => compareSphId(a.sphId, b.sphId));

  return [...measured, ...unmeasured].map((item, index) => ({ ...item, rank: index + 1 }));
}

/**
 * 本周榜单的响应体形状守卫（与其它大屏响应同理由：网关可能回 HTML 字符串）。
 */
export function isLiveWallWeeklyRankResponse(
  value: unknown,
): value is LiveWallWeeklyRankResponse {
  const body = value as Partial<LiveWallWeeklyRankResponse> | null;
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray(body.items) &&
    typeof body.metric === 'string' &&
    typeof body.weekStart === 'string' &&
    typeof body.weekEnd === 'string' &&
    typeof body.metricAsOf === 'string' &&
    typeof body.settledThrough === 'string' &&
    typeof body.isPartial === 'boolean' &&
    typeof body.degraded === 'boolean'
  );
}
