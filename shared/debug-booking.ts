import type { DebugBookingStatus } from '@shared/api.interface';
import { formatMinutesToHHmm } from '@shared/makeup-booking';
// 只借类型：类型导入在编译期擦除，不构成运行时循环
import type { DebugSlotPriorityDecision } from './debug-slot-priority';
import type {
  DebugAppealStatus,
  DebugBanStatus,
  DebugBanThreshold,
  DebugBanTier,
} from './debug-ban';
import type { DebugFeedbackGrade } from './debug-fulfillment';
import type { SystemSettings } from './system-settings';

/**
 * 调试预约领域共享契约（前后端单一来源）
 *
 * 资源模型：**N** 名调试师 × 每日 15:00-24:00 的 9 个 60 分钟调试档期。
 * 在岗规则：周一至周五全部在职成员并列；周六、周日默认休息。
 * 休息日需要值班时，由管理员在「时段管控 → 调试」逐档加开（`debug_slot_opening`）。
 *
 * ⚠️ 调试师名册**不在本文件里**。它由 `staff` / `staff_role` 两张表承载，管理员可在
 * 管理端增删（设计见 `docs/adr/0008-roster-is-data-admin-stays-hardcoded.md`）。
 * 本文件只声明形状与**纯推导规则**，
 * 名册由调用方（服务端的名册快照）作为参数传入——因此这里的函数是纯函数，可被任意上下文复用。
 *
 * 术语一律以 CONTEXT.md 为准：调试预约／调试师／调试档期／调试资格／调试人群／
 * 调试确认／调试反馈／反馈提醒／反馈挂起／补约／爽约／爽约封禁／申诉／迟到／待确认。
 */

/* ============================================================
 * 调试师
 * ============================================================ */

/**
 * 调试师 —— 提供直播间效果（美颜／灯光／声卡等）调试服务的人员。
 *
 * `id` 即 `staff_role.domain_code`：老成员沿用历史值（`debug_a` / `debug_b`），
 * 新成员是 uuid。正因如此，历史 `debug_booking.technician_id` **无需迁移**即可继续被解析
 * ——名册换人时新增一条、停用旧的一条，旧记录仍指向它当时的那位调试师。
 *
 * `name` 只用于展示。它由名册（数据库）提供，**本轮之后不得再把姓名当作标识**
 * （历史教训：按姓名比对会让改名与重名静默出错，见
 * `docs/adr/0009-roles-bind-to-immutable-user-id.md`）。
 */
export interface DebugTechnician {
  id: string;
  name: string;
  /**
   * 历史字段：是否参与过周六大小周轮值。
   *
   * 2026-11-16 起周六不再自动轮值（周末默认休息、由管理员逐档加开），
   * 本字段仅随人员接口返回用于历史追溯，**不参与任何排班推导**；
   * 人员面板不再暴露该开关，管理端也不再校验「轮值组恒为 2 人」。
   */
  weekendRotation: boolean;
}

/** 名册中按标识查找；未命中返回 undefined，由调用方决定兜底策略 */
export function findDebugTechnicianById(
  roster: readonly DebugTechnician[],
  id: string,
): DebugTechnician | undefined {
  return roster.find((technician) => technician.id === id);
}

/**
 * 调试师标识 → 展示名（用于日历、总览与维保块的房间名映射）。
 *
 * 查不到时**原样返回 id**，这是刻意的：名册可以停用成员，而历史预约与历史维保记录
 * 仍带着他的标识。返回原文，好过返回空串或抛错——后者会让历史记录在界面上变成空白，
 * 而那正是这一轮改造要避免的「改写历史」。
 */
export function getDebugTechnicianName(
  roster: readonly DebugTechnician[],
  id: string,
): string {
  return findDebugTechnicianById(roster, id)?.name ?? id;
}

/* ============================================================
 * 调试档期
 * ============================================================ */

/** 调试档期固定定义（前后端共享，单一来源）：15:00-24:00，每档 60 分钟，共 9 档 */
export const DEBUG_SLOTS = [
  { index: 1, name: '第1档 15:00-16:00' },
  { index: 2, name: '第2档 16:00-17:00' },
  { index: 3, name: '第3档 17:00-18:00' },
  { index: 4, name: '第4档 18:00-19:00' },
  { index: 5, name: '第5档 19:00-20:00' },
  { index: 6, name: '第6档 20:00-21:00' },
  { index: 7, name: '第7档 21:00-22:00' },
  { index: 8, name: '第8档 22:00-23:00' },
  { index: 9, name: '第9档 23:00-24:00' },
] as const;

/** 根据 slotIndex 获取档位名称 */
export function getDebugSlotName(slotIndex: number): string {
  return (
    DEBUG_SLOTS.find((slot) => slot.index === slotIndex)?.name ?? `第${slotIndex}档`
  );
}

/** 各档位时间区间（当天分钟数，半开区间），用于档期暂停与资格重叠判定 */
export const DEBUG_SLOT_MINUTES: Record<number, { start: number; end: number }> =
  {
    1: { start: 15 * 60, end: 16 * 60 },
    2: { start: 16 * 60, end: 17 * 60 },
    3: { start: 17 * 60, end: 18 * 60 },
    4: { start: 18 * 60, end: 19 * 60 },
    5: { start: 19 * 60, end: 20 * 60 },
    6: { start: 20 * 60, end: 21 * 60 },
    7: { start: 21 * 60, end: 22 * 60 },
    8: { start: 22 * 60, end: 23 * 60 },
    9: { start: 23 * 60, end: 24 * 60 },
  };

/**
 * 各档位开始时间（当天分钟数）。
 *
 * 由 DEBUG_SLOT_MINUTES 派生，不再手工维护第二份副本：
 * 两份手工表一旦只改一张，「可约到进行中的档」与「提前锁死档位」两条判定即分叉。
 */
export const DEBUG_SLOT_START_MINUTES: Record<number, number> = Object.fromEntries(
  Object.entries(DEBUG_SLOT_MINUTES).map(([index, range]) => [Number(index), range.start]),
);

/** 每天档位总数（单个调试师） */
export const DEBUG_SLOTS_PER_TECHNICIAN = DEBUG_SLOTS.length;

/**
 * 档位的时段文案（如 `15:00-16:00`）。
 *
 * **由分钟区间派生，不解析展示串**：`DEBUG_SLOTS[].name` 是「第N档 + 时段」拼成的单一展示串，
 * 按空格拆它一旦文案变动就会静默退化成空值。第 9 档结束落在 24:00，格式化后仍写作 `24:00`，
 * 与档位名一致。
 */
export function getDebugSlotTimeRange(slotIndex: number): string {
  const range = DEBUG_SLOT_MINUTES[slotIndex];
  if (!range) return '';
  return `${formatMinutesToHHmm(range.start)}-${formatMinutesToHHmm(range.end)}`;
}

/**
 * 档号文案（如 `第3档`）。
 *
 * 它单独成函数，是因为档号要在**两种排布**里出现：单行是 `第3档 17:00-18:00`，
 * 窄列是「档号 / 时段」上下两行（`DebugSlotLabel` 的 `stacked` 变体）。
 * 两处共用本函数，避免「第N档」这个拼法散落到组件里。
 *
 * 未知档号同样返回**空串**，与 `formatDebugSlotLabel` 一致——
 * 两个函数对「什么算合法档号」的判定必须同一口径，否则调用方要记两套。
 */
export function formatDebugSlotNumber(slotIndex: number): string {
  return DEBUG_SLOT_MINUTES[slotIndex] ? `第${slotIndex}档` : '';
}

/**
 * 档期的完整展示文案（如 `第3档 17:00-18:00`）。**展示一律用它，不要自己拼「第N档」。**
 *
 * 与 `getDebugSlotName` 的关系：后者是**下单当时的存档串**（也是 `DEBUG_SLOTS[].name`），
 * 供通知文案与审计留痕；本函数是**派生文案**。两者必须逐档一致——
 * `test/unit/debug-booking-domain.spec.ts` 有一条逐档一致性断言钉住这件事，
 * 改了分钟表或展示串的任一侧而未同步另一侧，用例会红。
 *
 * 未知 `slotIndex` 返回**空串**（不返回 `第N档`）：空串让调用方决定是否隐藏，
 * 不把非法档号伪装成一条看起来合法的档期。
 *
 * ⚠️ **与 `getDebugSlotName` 的兜底口径相反，这是刻意的**：它对未知档号 fail-open
 * （返回 `第${slotIndex}档`），本函数 fail-closed（返回空串）。差别来自消费者——
 * 前者手上的档号来自**已经存在那条记录**的场合，兜底成 `第N档` 好过让历史记录留白；
 * 后者是**界面上的一个候选格**，把非法档号渲染成一个像模像样的标签，
 * 会让人以为那里真有一个可约的档期。本仓两种先例并存（fail-open 见
 * `getDebugTechnicianName`，fail-closed 见 `normalizeDebugTypes`），此处取后者。
 */
export function formatDebugSlotLabel(slotIndex: number): string {
  const range = getDebugSlotTimeRange(slotIndex);
  if (!range) return '';
  return `${formatDebugSlotNumber(slotIndex)} ${range}`;
}

/* ============================================================
 * 日期与时刻工具（北京时间 UTC+8）
 * ============================================================ */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const BEIJING_OFFSET_MS = 8 * 3600000;

function parseDateParts(dateStr: string): [number, number, number] | null {
  const matched = DATE_PATTERN.exec(dateStr ?? '');
  if (!matched) return null;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return [year, month, day];
}

/** YYYY-MM-DD → 星期几（0=周日 ... 6=周六）；非法日期返回 null */
export function getDebugWeekday(dateStr: string): number | null {
  const parts = parseDateParts(dateStr);
  if (!parts) return null;
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
}

/** 北京时间「某日 + 当天第 N 分钟」对应的 UTC 毫秒数 */
function beijingMs(dateStr: string, minuteOfDay: number): number | null {
  const parts = parseDateParts(dateStr);
  if (!parts) return null;
  const utcMidnight = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  return utcMidnight + minuteOfDay * 60000 - BEIJING_OFFSET_MS;
}

/** 调试档期开始时刻的 UTC 毫秒数 */
export function getDebugSlotStartMs(
  bookingDate: string,
  slotIndex: number,
): number | null {
  const startMinute = DEBUG_SLOT_START_MINUTES[slotIndex];
  if (startMinute === undefined) return null;
  return beijingMs(bookingDate, startMinute);
}

/**
 * 调试档期结束时刻的 UTC 毫秒数。
 * 注意第 9 档（23:00-24:00）的结束时刻落在**次日 00:00**——反馈 24 小时基准与
 * 反馈提醒的日期回退都依赖这一点。
 */
export function getDebugSlotEndMs(
  bookingDate: string,
  slotIndex: number,
): number | null {
  const range = DEBUG_SLOT_MINUTES[slotIndex];
  if (!range) return null;
  return beijingMs(bookingDate, range.end);
}

/** 档期是否已开始（创建侧守卫：已开始的档期不可约） */
export function isDebugSlotStarted(
  bookingDate: string,
  slotIndex: number,
  nowMs?: number,
): boolean {
  const startMs = getDebugSlotStartMs(bookingDate, slotIndex);
  if (startMs === null) return false;
  return (nowMs ?? Date.now()) >= startMs;
}

/** 档期是否已结束（结束时刻起算；第 9 档为次日 00:00） */
export function isDebugBookingEnded(
  bookingDate: string,
  slotIndex: number,
  nowMs?: number,
): boolean {
  const endMs = getDebugSlotEndMs(bookingDate, slotIndex);
  if (endMs === null) return false;
  return (nowMs ?? Date.now()) >= endMs;
}

/* ============================================================
 * 在岗规则（工作日全员、周末默认休息）
 * ============================================================ */

/**
 * 某日是否为固定工作日排班日：周一至周五。
 *
 * 周六／周日默认休息；需要值班时由管理员逐档加开（`debug_slot_opening`），
 * 加开只影响具体档位，**不改变本函数的结论**。
 */
export function isDebugWorkingDay(dateStr: string): boolean {
  const weekday = getDebugWeekday(dateStr);
  return weekday !== null && weekday >= 1 && weekday <= 5;
}

/**
 * 某日**默认在岗**的调试师：
 *  - 周一至周五 → **全部在职成员**（在职即在岗，没有「在册但不排班」的中间态）
 *  - 周六、周日 → 空（默认休息；逐档加开由调用方叠加）
 *
 * `roster` 由调用方传入，必须**只含在职成员**（停用者不生成档期）。行序沿用入参顺序，
 * 因此服务端按 `id` 升序构造名册时，档期网格的行序是确定性的。
 */
export function resolveDebugOnDuty(
  dateStr: string,
  roster: readonly DebugTechnician[],
): readonly DebugTechnician[] {
  return isDebugWorkingDay(dateStr) ? roster : [];
}

/** 某日是否为调试排班日（周一至周五；周末默认休息） */
export function isDebugServingDay(dateStr: string): boolean {
  return isDebugWorkingDay(dateStr);
}

/** 某日**默认**可用档位数（= 工作日全员 × 9；周末加开不计入） */
export function countDebugSlotsOfDay(
  dateStr: string,
  roster: readonly DebugTechnician[],
): number {
  return resolveDebugOnDuty(dateStr, roster).length * DEBUG_SLOTS_PER_TECHNICIAN;
}

/* ============================================================
 * 调试类型与调试人群
 * ============================================================ */

/** 调试类型（可并行多选） */
export type DebugType = 'beauty' | 'lighting' | 'sound' | 'other';

export const DEBUG_TYPES: readonly DebugType[] = [
  'beauty',
  'lighting',
  'sound',
  'other',
];

export const DEBUG_TYPE_LABELS: Record<DebugType, string> = {
  beauty: '美颜',
  lighting: '灯光',
  sound: '声卡',
  other: '其他',
};

/** 选「其他」时必须填写具体需求 */
export const DEBUG_OTHER_TYPE: DebugType = 'other';

export function isDebugType(value: string): value is DebugType {
  return (DEBUG_TYPES as readonly string[]).includes(value);
}

/** 调试人群（单选、三选一互斥） */
export type DebugCategory = 'dance' | 'beauty' | 'newbie';

export const DEBUG_CATEGORIES: readonly DebugCategory[] = [
  'dance',
  'beauty',
  'newbie',
];

export const DEBUG_CATEGORY_LABELS: Record<DebugCategory, string> = {
  dance: '舞蹈主播',
  beauty: '颜值主播',
  newbie: '新人主播',
};

/** 仅新人主播可选的人群类别 */
export const DEBUG_NEWBIE_CATEGORY: DebugCategory = 'newbie';

export function isDebugCategory(value: string): value is DebugCategory {
  return (DEBUG_CATEGORIES as readonly string[]).includes(value);
}

/* ============================================================
 * 调试确认：履约判定与责任归属
 * ============================================================ */

/**
 * 履约判定（与预约状态正交，不得写进 status）。
 * 待确认 = verdict 为空；已调试 = normal | late。
 */
export type DebugVerdict = 'normal' | 'late' | 'undebugged';

export const DEBUG_VERDICT_LABELS: Record<DebugVerdict, string> = {
  normal: '已调试',
  late: '迟到',
  undebugged: '未调试',
};

/** 未调试责任归属（调试师确认时必选） */
export type DebugAttribution =
  | 'streamer_absent'
  | 'technician_absent'
  | 'force_majeure'
  | 'other';

export const DEBUG_ATTRIBUTIONS: readonly DebugAttribution[] = [
  'streamer_absent',
  'technician_absent',
  'force_majeure',
  'other',
];

export const DEBUG_ATTRIBUTION_LABELS: Record<DebugAttribution, string> = {
  streamer_absent: '主播未到场',
  technician_absent: '调试师未到场',
  force_majeure: '不可抗力',
  other: '其他',
};

/** 迟到宽限阈值（分钟）：≤15 分钟记「迟到」，不计爽约 */
export const DEBUG_LATE_GRACE_MINUTES = 15;

/** 反馈提醒触发时点：档期结束后 15 分钟（需求四(七)） */
export const DEBUG_FEEDBACK_REMIND_DELAY_MINUTES = 15;

/**
 * 确认提醒触发时点：档期开始**后** 15 分钟（与反馈提醒的 DELAY 语义对齐）。
 *
 * 提醒的是**催确认**：档期已开始、可以确认了，给尚未提交到场确认的调试师一条催办。
 * 到场前的「即将开始」提示由新建预约通知承担（「请提前 15 分钟到场准备」）。
 */
export const DEBUG_CONFIRM_REMIND_DELAY_MINUTES = 15;

/**
 * 最后一个档位的序号（23:00-24:00）。
 * 它的结束时刻落在**次日 00:00**，因此它的提醒（次日 00:15）触发时，
 * 要查询的是**前一天**的档期——这是 9 个触发器里唯一需要回退日期的一个。
 */
export const DEBUG_LAST_SLOT_INDEX = 9;

export function isDebugAttribution(value: string): value is DebugAttribution {
  return (DEBUG_ATTRIBUTIONS as readonly string[]).includes(value);
}



/* ============================================================
 * 调试资格重叠判定
 * ============================================================ */



/**
 * 调试档期与「某一自然日的分钟区间」是否重叠（左闭右开，端点相接不算重叠）。
 *
 * 调用方负责把可能跨午夜的直播预约拆成**按日**的分钟区段，再逐段与本函数比对；
 * 因此这里只在「同一自然日」前提下比较区间。
 */
export function debugSlotOverlapsDaySegment(
  slotIndex: number,
  segmentDate: string,
  slotDate: string,
  segmentStartMinute: number,
  segmentEndMinute: number,
): boolean {
  if (segmentDate !== slotDate) return false;
  const range = DEBUG_SLOT_MINUTES[slotIndex];
  if (!range) return false;
  return range.start < segmentEndMinute && segmentStartMinute < range.end;
}

/* ============================================================
 * 调试类型取值收窄
 * ============================================================ */

/**
 * 调试类型字段是 jsonb，读回来是 `unknown`。
 * 这里过滤掉非本域词汇（历史脏数据/人为写入），保证上层拿到的一定是合法 `DebugType[]`。
 */
export function normalizeDebugTypes(value: unknown): DebugType[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is DebugType => typeof item === 'string' && isDebugType(item),
  );
}

/* ============================================================
 * 查询接口契约（档期视图 / 我的预约 / 资格预检）
 * ============================================================ */

/**
 * 档期在视图中的状态（优先级：booked > suspended > closed > past > available）。
 *
 * `closed` = 休息：周末默认不排班、且该档未被管理员加开。
 */
export type DebugSlotState = 'available' | 'booked' | 'suspended' | 'past' | 'closed';

/** 档位占用者摘要（档期视图展示用，只给排期所需的最少信息） */
export interface DebugSlotOccupant {
  id: string;
  streamerNickname: string;
  operatorName: string;
  isNewbie: boolean;
  /** 线上标识创建时快照（ADR-0024）：true=线上 / false=线下 / null=历史行（旧口径，仅展示） */
  isOnlineStreamer: boolean | null;
  /** 调试前照片（运营创建时必填）；现场打卡图（调试师确认时，verdict=normal 必填）；反馈图（运营反馈时必填） */
  beforeImage?: string | null;
  onsiteImage?: string | null;
  feedbackImage?: string | null;
  /** 履约判定（NULL=待确认 / normal / late / undebugged），与 status 正交 */
  verdict?: DebugVerdict | null;
  /** 运营反馈评价（excellent / good / needs_improvement） */
  feedbackGrade?: DebugFeedbackGrade | null;
}

export interface DebugScheduleSlot {
  slotIndex: number;
  slotName: string;
  state: DebugSlotState;
  /** 仅 state === 'booked' 时非空 */
  occupant: DebugSlotOccupant | null;
}

export interface DebugTechnicianSchedule {
  technicianId: string;
  technicianName: string;
  slots: DebugScheduleSlot[];
}

export interface DebugScheduleResponse {
  date: string;
  /**
   * 该日是否为默认排班日（周一至周五）。周末恒为 false，
   * 但管理员加开后 `technicians` 仍可能非空——档期板的渲染门应判行数而非本字段。
   */
  serving: boolean;
  technicians: DebugTechnicianSchedule[];
}

/** 调试师本人的排班（只返回自己一行，避免把同事的预约暴露给调试师） */
export interface MyDebugScheduleResponse {
  date: string;
  /** 非调试师身份时为 null */
  technician: DebugTechnicianSchedule | null;
}

/** 管理端时段管控：单格状态（open=可约、suspended=已暂停、closed=休息、booked=已占用） */
export type AdminDebugSlotState =
  | 'open'
  | 'suspended'
  | 'closed'
  | 'booked';

export interface AdminDebugSlotCell {
  slotIndex: number;
  state: AdminDebugSlotState;
}

export interface AdminDebugTechnicianSlots {
  technicianId: string;
  technicianName: string;
  slots: AdminDebugSlotCell[];
}

export interface AdminDebugSlotBoardResponse {
  date: string;
  workingDay: boolean;
  technicians: AdminDebugTechnicianSlots[];
}

export interface ToggleDebugSlotBody {
  date: string;
  technicianId: string;
  slotIndex: number;
}

export interface ToggleDebugSlotResponse {
  state: AdminDebugSlotState;
  message: string;
}

export interface MyDebugBookingItem {
  id: string;
  bookingDate: string;
  technicianId: string;
  technicianName: string;
  slotIndex: number;
  slotName: string;
  streamerNickname: string;
  streamerSphId: string | null;
  isNewbie: boolean;
  /** 线上标识创建时快照（ADR-0024）：true=线上 / false=线下 / null=历史行（旧口径，仅展示） */
  isOnlineStreamer: boolean | null;
  streamerCategory: DebugCategory;
  debugTypes: DebugType[];
  debugOtherNote: string | null;
  operatorName: string;
  status: DebugBookingStatus;
  /** 待确认 = null */
  verdict: DebugVerdict | null;
  attribution: DebugAttribution | null;
  attributionNote: string | null;
  /** 迟到分钟数（仅留痕，不计入爽约） */
  lateMinutes: number | null;
  /** 调试前照片：运营在创建时提交；该列上线前创建的存量预约为空 */
  beforeImage: string | null;
  /** 反馈三件套：照片与评价为必填，建议选填；未上传时为空 */
  feedbackImage: string | null;
  feedbackGrade: DebugFeedbackGrade | null;
  feedbackComment: string | null;
  feedbackAt: string | null;
  cancelReason: string | null;
  /**
   * 本次调试对应的直播间名（由 `linked_live_booking_id` 关联实时读出）。
   * 调试师据此知道去哪个房间；无关联（豁免资格且当天无同时段直播预约）时为 null。
   */
  liveRoomName: string | null;
}

export interface MyDebugBookingsResponse {
  items: MyDebugBookingItem[];
}

export interface DebugConfirmationBody {
  /** 确认结果：已调试 / 迟到 / 未调试 */
  verdict: DebugVerdict;
  /** `已调试` 必填：现场图片 */
  onsiteImage?: string;
  /** `迟到` 选填：迟到分钟数（仅留痕） */
  lateMinutes?: number;
  /** `未调试` 必填：责任归属 */
  attribution?: DebugAttribution;
  /** `未调试` 且归属为「其他」时必填 */
  attributionNote?: string;
}

export interface DebugConfirmationResponse {
  id: string;
  verdict: DebugVerdict;
  attribution: DebugAttribution | null;
  /** 该档期是否因此产生反馈义务（已调试 = 正常／迟到） */
  feedbackRequired: boolean;
  /** 本次确认是否让累计爽约**首次命中**某档阈值并触发了新封禁 */
  banTriggered?: {
    tier: DebugBanTier;
    threshold: DebugBanThreshold;
    noShowCount: number;
  } | null;
  message: string;
}

export interface DebugFeedbackBody {
  /** 调试后照片（必填） */
  feedbackImage: string;
  /** 评价（必填） */
  feedbackGrade: DebugFeedbackGrade;
  /** 建议（选填） */
  feedbackComment?: string;
}

export interface DebugFeedbackResponse {
  id: string;
  /**
   * 提交后是否**仍**被挂起：挂起按运营整体判定、不按条叠加，
   * 因此名下还有别的缺口时，补完这一条也不会解除。
   */
  stillHeld: boolean;
  message: string;
}

/** 管理端：一条「反馈缺失」档期（已调试、超 24 小时仍缺反馈） */
export interface DebugFeedbackGapItem {
  id: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  streamerNickname: string;
  technicianName: string;
  operatorName: string;
}

export interface DebugFeedbackGapsResponse {
  items: DebugFeedbackGapItem[];
  /** 涉及多少个运营（一个运营名下可能有多条缺口，挂起按运营整体判定） */
  operatorCount: number;
}

export interface DebugFeedbackHoldResponse {
  held: boolean;
  /** 名下「已调试且超 24 小时缺反馈」的档期数；0 即未挂起 */
  gapCount: number;
  message: string;
}

/**
 * 新人判定预检出参（前端据此决定「新人主播」人群是否可选）。
 * 与档位无关，因此在选定主播后即可调用，不必等填完档期。
 */
export interface DebugNewbieCheckResponse {
  isNewbie: boolean;
  message: string;
}

/** 触发封禁的那一场调试预约（管理端"封禁记录及对应场次"） */
export interface DebugBanTriggerBooking {
  id: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  streamerNickname: string;
}

export interface DebugBanItem {
  id: string;
  operatorName: string;
  tier: DebugBanTier;
  threshold: DebugBanThreshold;
  /** 触发该封禁时的累计爽约次数 */
  noShowCount: number;
  status: DebugBanStatus;
  /** 当前是否生效（**纯派生**：定时档到期即 false，不需要任何解封动作） */
  active: boolean;
  bannedAt: string;
  /** 定时档的解封时刻；永久档为 null */
  until: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  liftReason: string | null;
  appealStatus: DebugAppealStatus;
  appealReason: string | null;
  appealedAt: string | null;
  /** 触发该封禁的场次；缺失时为 null */
  triggerBooking: DebugBanTriggerBooking | null;
}

export interface DebugBanListResponse {
  items: DebugBanItem[];
  /** 生效中的条数（列表头部展示用） */
  activeCount: number;
}

export interface MyDebugBanResponse {
  /** 累计爽约次数（长期累计，不设清零时限） */
  strikeCount: number;
  /** 下一档阈值；已达最高档返回 null */
  nextThreshold: DebugBanThreshold | null;
  /** 距离下一档还差几次 */
  remainingToNext: number | null;
  activeBan: DebugBanItem | null;
  items: DebugBanItem[];
}

export interface DebugBanAppealBody {
  reason: string;
}

export interface DebugBanLiftBody {
  reason: string;
}

export interface ResolveDebugBanAppealBody {
  approved: boolean;
  /** 管理员裁定说明（驳回时建议填写） */
  reason?: string;
}

export interface DebugBanActionResponse {
  id: string;
  status: DebugBanStatus;
  appealStatus: DebugAppealStatus;
  message: string;
}

export interface AwaitingConfirmationItem {
  id: string;
  bookingDate: string;
  technicianId: string;
  technicianName: string;
  slotIndex: number;
  slotName: string;
  streamerNickname: string;
  operatorName: string;
  /** 档期结束时刻（UTC 毫秒），用于展示已等待时长 */
  /** 线上标识创建时快照（ADR-0024）：true=线上 / false=线下 / null=历史行（旧口径，仅展示） */
  isOnlineStreamer: boolean | null;
  slotEndMs: number | null;
  /** 档期结束后超过 24 小时仍未确认 → 管理端高亮 */
  overdue: boolean;
}

export interface AwaitingConfirmationResponse {
  items: AwaitingConfirmationItem[];
  overdueCount: number;
}

/** 匹配预览里的候选直播间（与档期时段重叠的在册直播预约） */
export interface DebugMatchCandidate {
  id: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  roomName: string;
}

/** 撞档预告：档位已被他人的已确认预约占用时的裁决结论 */
export interface DebugMatchOccupancyPreview {
  streamerNickname: string;
  operatorName: string;
  /** 占用方是否线下（实时判定，不读快照列） */
  occupantOffline: boolean;
  /** `bump` = 本次可挤占；`blocked` = 会被拒绝（文案见 message） */
  decision: 'bump' | 'blocked';
  message: string;
}

/**
 * 匹配预览（线下凭证 ADR-0024 / 裁决表 ADR-0022 决策 3）：回答「提交后会发生什么」，
 * **不是门禁**。
 *
 * 取消资格前置后，前端没有任何理由在提交前阻断用户——预览只负责把
 * 「候选几个直播间／主播是不是线上／撞档能不能挤占」提前说清楚。
 */
export interface DebugMatchPreviewResponse {
  /** 与档期时段重叠的在册直播预约（选房间用；为空表示可以留空） */
  candidates: DebugMatchCandidate[];
  /** 线上标识：true = 线上（系统内无临近在册直播预约）、false = 线下（搜得到） */
  onlineStreamer: boolean;
  /** 该主播当日距档位最近的在册直播间隔（分钟）；当日无在册直播为 null */
  distanceMinutes: number | null;
  /** 线下凭证是否成立（距最近在册直播 ≤ 120 分钟） */
  offline: boolean;
  /** 档位空闲时为 null */
  occupancy: DebugMatchOccupancyPreview | null;
  message: string;
  /** @deprecated 兼容旧前端：预览不再阻断，恒为 true；客户端改用 candidates 后移除 */
  eligible: boolean;
  /** @deprecated 兼容旧前端：候选首条；改用 candidates 后移除 */
  liveBookingId: string | null;
}

/**
 * 裁决结果 → 拒绝文案。与 \`resolveDebugSlotPriority\` 的 reject 值一一对应，
 * 服务端与前端（预览提示）共用同一句话（ADR-0016 的同源要求）。
 */
export function debugRejectMessage(
  decision: DebugSlotPriorityDecision,
): string {
  switch (decision) {
    case 'reject_offline_priority':
      return DEBUG_SLOT_OFFLINE_PRIORITY_MESSAGE;
    case 'reject_closer_offline':
      return DEBUG_SLOT_CLOSER_OFFLINE_MESSAGE;
    default:
      return DEBUG_SLOT_TAKEN_MESSAGE;
  }
}


/**
 * 该档期同时段有多个直播间预约、但创建时没指定用哪一个。
 * 「必选」的含义是让调试师知道该去哪个房间，而不是可选参考。
 */
export const DEBUG_LIVE_ROOM_REQUIRED_MESSAGE =
  '该主播在所选档期有多个直播间预约，请选择本次调试对应的直播间';

/** 传入的直播间预约与主播/档期不匹配（前端传错或被并发改时段） */
export const DEBUG_LIVE_ROOM_MISMATCH_MESSAGE =
  '所选直播间与该主播或档期时段不匹配，请重新选择';

/**
 * 直播间预约失效导致调试预约被系统自动释放时的取消原因前缀。
 * 用于把「系统释放」与「运营主动取消」「管理员强制取消」区分开。
 */
export const DEBUG_AUTO_RELEASE_REASON = '直播间预约已失效，系统自动释放';

/** 非新人选择「新人主播」人群时的统一提示 */
export const DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE =
  '「新人主播」分类仅对新人主播开放（该主播当日暂无可关联的试播排班）';

/** 选「其他」调试类型但未填备注时的统一提示 */
export const DEBUG_OTHER_NOTE_REQUIRED_MESSAGE = '请填写「其他」调试需求';

/** 创建调试预约时未提交调试前照片的统一提示 */
export const DEBUG_BEFORE_IMAGE_REQUIRED_MESSAGE = '请上传调试前照片';

/** 反馈挂起（未传反馈）时的统一提示 */
export const DEBUG_FEEDBACK_HOLD_MESSAGE =
  '您名下有尚未上传反馈的调试预约，请先上传反馈后再约下一条';

/** 档期已被占用的统一提示（先到先得） */
export const DEBUG_SLOT_TAKEN_MESSAGE = '该档期已被预约，请选择其它档期';

/**
 * 撞档拒绝的三种文案，与 `resolveDebugSlotPriority` 的三个 reject 值一一对应
 * （判定与文案同源，ADR-0016 的同源要求在服务端同样成立）。
 */
export const DEBUG_SLOT_OFFLINE_PRIORITY_MESSAGE =
  '该档期已被线下主播优先占用（线下主播优先于线上），请选择其它档期';

export const DEBUG_SLOT_CLOSER_OFFLINE_MESSAGE =
  '该档期已被距直播时段更近的线下主播占用（仅更近才能挤占，同距按先到先得）';

/** 挤占成立时，被挤占预约写入的取消原因（与「运营主动取消」「系统释放」区隔开） */
export const DEBUG_SLOT_BUMPED_REASON = '档期被线下主播的调试预约优先占用';

/** 预约窗口规则按当前模式生成，避免 rolling 模式仍展示周五开放下周的旧口径。 */
export function getDebugBookingWindowRuleMessage(
  settings: Pick<SystemSettings, 'bookingWindowMode' | 'rollingWindowDays'>,
): string {
  return settings.bookingWindowMode === 'rolling_days'
    ? `可预约今天起未来 ${settings.rollingWindowDays} 天内的日期`
    : '本周随时可约；下周档期于本周五 16:00 开放';
}

/** 周滚动模式的默认规则（供错误响应及无设置上下文复用）。 */
export const DEBUG_BOOKING_WINDOW_RULE_MESSAGE = getDebugBookingWindowRuleMessage({
  bookingWindowMode: 'weekly_friday_16',
  rollingWindowDays: 14,
});

/** 窗口外日期被拒时的统一提示；前端创建页按当前设置动态补充规则。 */
export const DEBUG_BOOKING_OUT_OF_WINDOW_MESSAGE =
  `该日期尚未开放预约（${DEBUG_BOOKING_WINDOW_RULE_MESSAGE}）`;

/* ============================================================
 * 创建接口契约
 * ============================================================ */

/** 创建调试预约的请求体（前端与 DTO 共用同一形状，避免两处漂移） */
export interface CreateDebugBookingBody {
  bookingDate: string;
  technicianId: string;
  slotIndex: number;
  streamerNickname: string;
  /** 可空：新人主播允许手填昵称、不强制匹配系统内主播 */
  streamerSphId?: string;
  streamerCategory: DebugCategory;
  /** 可并行多选；含 'other' 时 debugOtherNote 必填 */
  debugTypes: DebugType[];
  /** 调试前照片（必填）：运营在创建时提交的调试前状态；与调试师在确认时提交的现场图片不是一回事 */
  beforeImage: string;
  debugOtherNote?: string;
  /**
   * 本次调试对应的直播间预约 id。
   * 该档期同时段有多条直播预约时必填（让调试师知道去哪个房间）；
   * 只有一条时后端自动关联；一条都没有时仅「只具备调试预约权限」的角色可留空。
   */
  liveBookingId?: string;
  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链，但不落库、不发通知，
   * 用于发现运营侧会被拦截的问题。非管理员携带此字段无效（忽略，不构成旁路）。
   */
  preview?: boolean;
}

export interface CreateDebugBookingResponse {
  id: string;
  status: DebugBookingStatus;
  message: string;
  /** 权限预演结果（true 表示本次未落库，message 为预演结论） */
  preview?: boolean;
}

export interface CancelDebugBookingBody {
  /** 取消原因（必填） */
  reason: string;
}

export interface CancelDebugBookingResponse {
  id: string;
  status: DebugBookingStatus;
  message: string;
}

/** 档期已开始、运营不可再取消（管理员豁免） */
export const DEBUG_SLOT_STARTED_CANCEL_MESSAGE = '该档期已开始，不可取消';

/** 档期尚未开始、调试师不可提前确认 */
export const DEBUG_SLOT_NOT_STARTED_CONFIRM_MESSAGE = '档期尚未开始，暂不能确认';

/** 休息日未加开档位的统一提示（动态部分为调试师姓名与日期） */
export function debugRestDayMessage(name: string, date: string): string {
  return `${name} 在 ${date} 休息，如需加开请联系管理员`;
}

/** 校验载荷自洽性：选「其他」必须说明具体需求 */
export function hasRequiredOtherNote(input: {
  debugTypes: readonly DebugType[];
  debugOtherNote?: string | null;
}): boolean {
  if (!input.debugTypes.includes(DEBUG_OTHER_TYPE)) return true;
  return Boolean(input.debugOtherNote?.trim());
}

export interface BatchToggleDebugSlotItem {
  technicianId: string;
  slotIndex: number;
}

export interface BatchToggleDebugSlotsBody {
  date: string;
  action: 'close' | 'open';
  items: BatchToggleDebugSlotItem[];
  reason?: string;
}

export interface BatchToggleDebugSlotsResponse {
  updatedCount: number;
  message: string;
}

export * from './debug-slot-priority';

export * from './debug-ban';

export * from './debug-fulfillment';
