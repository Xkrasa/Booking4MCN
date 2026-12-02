import type { MakeupBookingStatus } from '@shared/api.interface';

/** 化妆间固定档位定义（前后端共享，单一来源） */
export const MAKEUP_SLOTS = [
  { index: 1, name: '第1档 13:00-14:30' },
  { index: 2, name: '第2档 14:40-16:10' },
  { index: 3, name: '第3档 16:20-17:50' },
  { index: 4, name: '第4档 18:30-20:00' },
  { index: 5, name: '第5档 20:10-21:40' },
] as const;

/** 根据 slotIndex 获取档位名称 */
export function getMakeupSlotName(slotIndex: number): string {
  return MAKEUP_SLOTS.find((s) => s.index === slotIndex)?.name ?? `第${slotIndex}档`;
}

/** 各档位开始时间（当天分钟数），用于妆造师考勤判定 */
export const MAKEUP_SLOT_START_MINUTES: Record<number, number> = {
  1: 13 * 60, // 13:00
  2: 14 * 60 + 40, // 14:40
  3: 16 * 60 + 20, // 16:20
  4: 18 * 60 + 30, // 18:30
  5: 20 * 60 + 10, // 20:10
};

/** 各档位时间区间（当天分钟数，半开区间），用于维保重叠判定 */
export const MAKEUP_SLOT_MINUTES: Record<
  number,
  { start: number; end: number }
> = {
  1: { start: 13 * 60, end: 14 * 60 + 30 }, // 13:00-14:30
  2: { start: 14 * 60 + 40, end: 16 * 60 + 10 }, // 14:40-16:10
  3: { start: 16 * 60 + 20, end: 17 * 60 + 50 }, // 16:20-17:50
  4: { start: 18 * 60 + 30, end: 20 * 60 }, // 18:30-20:00
  5: { start: 20 * 60 + 10, end: 21 * 60 + 40 }, // 20:10-21:40
};

/** 妆造师选项（管理员维护，新增妆造师时在此追加） */
export const MAKEUP_ARTIST_OPTIONS = ['妆造师A', '妆造师B'];

/** 分钟数 → HH:mm */
export function formatMinutesToHHmm(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 档位的时段文案（如 `13:00-14:30`）。
 *
 * **由分钟区间派生，不解析展示串**：`MAKEUP_SLOTS[].name` 是「第N档 + 时段」拼成的
 * 单一展示串，按空格拆它一旦文案变动就会静默退化成空值。
 */
export function getMakeupSlotTimeRange(slotIndex: number): string {
  const range = MAKEUP_SLOT_MINUTES[slotIndex];
  if (!range) return '';
  return `${formatMinutesToHHmm(range.start)}-${formatMinutesToHHmm(range.end)}`;
}

/**
 * 档位的「档号 + 时段」完整文案（如 `第3档 16:20-17:50`）。
 *
 * **适用场景**：需要一整句「哪个档位、几点到几点」的地方（tooltip、提示语、日志）。
 * **不适用**：只需要时段的**列头**用 `getMakeupSlotTimeRange`；档位网格里按钮上的
 * `第N档` 是**列内标签**（正上方表头已经给了时段），不归本函数管——
 * 把它换成完整文案会挤掉格子里的状态图标，且与表头重复。
 *
 * 与 `getMakeupSlotName` 的关系：后者是**下单当时的存档串**（也是 `MAKEUP_SLOTS[].name`），
 * 供通知文案与审计留痕；本函数是**派生文案**。两者必须逐档一致——
 * `test/unit/room-maintenance-overlap.spec.ts` 里有两条断言分别钉住
 * 「文案长什么样」与「两侧是否漂移」。
 *
 * 未知 `slotIndex` 返回**空串**（不返回 `第N档`）：空串让调用方决定是否隐藏，
 * 不把非法档号伪装成一条看起来合法的档期。口径与 `formatDebugSlotLabel` 一致。
 */
export function formatMakeupSlotLabel(slotIndex: number): string {
  const range = getMakeupSlotTimeRange(slotIndex);
  if (!range) return '';
  return `第${slotIndex}档 ${range}`;
}

/** 妆造师考勤判定结果：正常履约 | 迟到（≤15 分钟）| 违约（>15 分钟） */
export type MakeupAttendanceVerdict = 'normal' | 'late' | 'breach';

/**
 * 妆造考勤判定（实际到岗时间对比档位开始时间）
 *  - arriveMinute - slotStartMinute <= 0 -> 'normal'（提前或准时到岗）
 *  - 0 < arriveMinute - slotStartMinute <= 15 -> 'late'
 *  - arriveMinute - slotStartMinute > 15 -> 'breach'
 */
export function judgeMakeupAttendance(
  slotStartMinute: number,
  arriveMinute: number,
): MakeupAttendanceVerdict {
  const diff = arriveMinute - slotStartMinute;
  if (diff <= 0) return 'normal';
  return diff <= 15 ? 'late' : 'breach';
}

/**
 * attendance_status 字段词汇表（makeup_booking.attendance_status）
 *
 * `breach` 由**临期取消爽约路径**写入（`makeup-booking.service.ts` 取消分支，
 * 「不足 2 小时取消」），与人工录入三值并存；反向映射
 * `mapAttendanceStatusToVerdict` 早已显式容忍它。2026-09-20 验收（票 07）
 * 将其收编进词表——此前两个客户端的标签映射无此键，爽约取消的预约在
 * 「我的预约」与档位网格上不显示任何考勤标签（静默降级）。
 */
export type MakeupAttendanceStatus = 'on_time' | 'late' | 'absent' | 'breach';

/**
 * attendance_status → 展示标签（单一来源，前后端共用）。
 *
 * `breach` 用 `tone-breach-*`（AGENTS.md 令牌速查：违约/爽约归 breach 家族），
 * 与管理端 `MakeupAttendance.tsx` 的 verdict 徽标同族；其余三值维持既有
 * 模板令牌取值不变（避免顺手改既有观感）。
 * 未知值不在映射内，消费方以「取不到键就不渲染」守卫（历史脏数据兜底）。
 */
export const MAKEUP_ATTENDANCE_STATUS_LABELS: Record<
  MakeupAttendanceStatus,
  { label: string; className: string }
> = {
  on_time: { label: '准时', className: 'border-transparent bg-success/15 text-success' },
  late: { label: '迟到', className: 'border-transparent bg-warning/15 text-warning' },
  absent: { label: '缺席', className: 'border-transparent bg-destructive/15 text-destructive' },
  breach: {
    label: '爽约',
    className:
      'bg-tone-breach-50 text-tone-breach-800 border border-tone-breach-200',
  },
};

/**
 * verdict → attendance_status（词表交界唯一权威）：
 * normal → on_time / late → late / breach → absent
 */
export function mapVerdictToAttendanceStatus(
  verdict: MakeupAttendanceVerdict,
): MakeupAttendanceStatus {
  if (verdict === 'normal') return 'on_time';
  if (verdict === 'late') return 'late';
  return 'absent';
}

/**
 * attendance_status → verdict（反向，宽容历史脏数据）：
 * on_time → normal / late → late / absent、breach → breach；未知值兜底 normal
 */
export function mapAttendanceStatusToVerdict(
  status: string,
): MakeupAttendanceVerdict {
  if (status === 'late') return 'late';
  if (status === 'absent' || status === 'breach') return 'breach';
  return 'normal';
}

/**
 * 根据直播开播时间（如 14 表示 14:00），智能推算最匹配的化妆档位
 * （尽量让化妆在开播前完成；最早一档之前没有可选，退回第1档）。
 *
 * 2026-10-28 档位整体后移（13:00 起），阈值随之从 13/15/17/19 改为 15/17/19/21：
 * 每档的推荐区间是"该档结束时间早于开播整点"的最大档位。
 */
export function recommendMakeupSlotByLiveStartHour(startHour: number): number {
  if (startHour <= 15) return 1; // 第1档 13:00-14:30 -> 适合 15:00 及之前开播
  if (startHour <= 17) return 2; // 第2档 14:40-16:10 -> 适合 16:00~17:00 开播
  if (startHour <= 19) return 3; // 第3档 16:20-17:50 -> 适合 18:00~19:00 开播
  if (startHour <= 21) return 4; // 第4档 18:30-20:00 -> 适合 20:00~21:00 开播
  return 5; // 第5档 20:10-21:40 -> 适合 22:00 及之后开播
}

/**
 * 妆造预约分类：
 *  - streamer：主播预约（默认，有 SphID 数据）
 *  - trial：新人预约（无后台数据，仅输入名称；须先有当天 trial 试播排班）
 *  - short_video：短视频预约（无后台数据，仅输入名称）
 */
export type MakeupBookingType = 'streamer' | 'trial' | 'short_video';

export const MAKEUP_BOOKING_TYPE_LABELS: Record<MakeupBookingType, string> = {
  streamer: '主播预约',
  trial: '新人预约',
  short_video: '短视频预约',
};

export interface CreateMakeupBookingBody {
  roomId: string;
  bookingDate: string;
  slotIndex: number;
  artistName: string;
  associatedSphId?: string;
  /** 关联主播昵称（新主播手动输入时可选；来自 dim_anchor 时自动反查） */
  associatedNickname?: string;
  operatorName?: string;
  /** 妆造预约分类，默认 streamer */
  bookingType?: MakeupBookingType;
  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链，但不落库、不发通知，
   * 用于发现运营侧会被拦截的问题。非管理员携带此字段无效（忽略，不构成旁路）。
   */
  preview?: boolean;
}

export interface CreateMakeupBookingResponse {
  status: MakeupBookingStatus;
  message: string;
  winnerStreamer?: string;
  winnerScore?: number;
  /** 权限预演结果（true 表示本次未落库，message 为预演结论） */
  preview?: boolean;
}

/** 某日某化妆间档位状态查询返回项 */
export interface MakeupBookingSlotItem {
  id: string;
  slotIndex: number;
  slotName: string;
  artistName: string;
  status: MakeupBookingStatus;
  associatedStreamer?: string;
  /** 关联主播昵称（手动输入的新主播） */
  associatedNickname?: string;
  /** 妆造预约分类 */
  bookingType?: MakeupBookingType;
  compositeScore?: number;
  makeupEffect?: string | null;
  attendanceStatus?: string | null;
  /** 妆造效果图 URL（妆造师填写） */
  makeupEffectImage?: string | null;
  /** 上镜效果图 URL（运营填写） */
  onscreenImage?: string | null;
}

export interface MyMakeupBookingItem {
  id: string;
  roomName: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  artistName: string;
  associatedStreamer: string;
  /** 妆造预约分类 */
  bookingType?: MakeupBookingType;
  status: MakeupBookingStatus;
  makeupEffect: string | null;
  attendanceStatus: string | null;
  /** 妆造效果图 URL（妆造师填写） */
  makeupEffectImage: string | null;
  /** 上镜效果图 URL（运营填写） */
  onscreenImage: string | null;
  winnerStreamer?: string;
  winnerScore?: number;
  /** 取消原因（status=cancelled 时由服务端下发） */
  cancelReason?: string | null;
}

export interface MakeupRoomItem {
  id: string;
  name: string;
  tags?: string[];
}

export interface StreamerOption {
  id: string;
  nickname: string;
  sphId: string;
  compositeScore: number;
  grade: string;
  /** 迟到次数 */
  lateCount?: number;
  /** 守约次数 */
  onTimeCount?: number;
}

export interface CancelMakeupBookingResponse {
  success: boolean;
  message: string;
}

export interface UpdateMakeupEffectBody {
  makeupEffect?: string;
  attendanceStatus?: 'on_time' | 'late' | 'absent';
  /** 妆造效果图 URL（妆造师填写） */
  makeupEffectImage?: string;
  /** 上镜效果图 URL（运营填写） */
  onscreenImage?: string;
}

export interface UpdateMakeupEffectResponse {
  success: boolean;
  message: string;
}

/** 妆造师考勤列表项（管理员录入页） */
export interface MakeupAttendanceItem {
  bookingId: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  slotStartTime: string; // HH:mm
  artistName: string;
  associatedStreamer: string;
  /** makeup_booking 上已有的考勤状态（late/breach 由系统判定写入） */
  attendanceStatus: string | null;
  recorded: boolean;
  actualArriveTime?: string; // HH:mm
  verdict?: MakeupAttendanceVerdict;
  /** 管理员人工标注的迟到/违约原因（#15，选填） */
  reason?: string | null;
  /** 该场是否已被豁免（#5：豁免不计入封禁累计，但记录保留） */
  waived?: boolean;
}

export interface RecordMakeupAttendanceBody {
  bookingId: string;
  /** 实际到岗时间 HH:mm */
  arriveTime: string;
  /** 管理员人工标注的迟到/违约原因（#15，选填） */
  reason?: string;
}

export interface RecordMakeupAttendanceResponse {
  success: boolean;
  message: string;
  verdict: MakeupAttendanceVerdict;
}

/** 妆造封禁违规场次明细（仅系统自动封禁行携带） */
export interface MakeupBanViolation {
  /** 对应预约 id（豁免操作按它定位考勤行） */
  bookingId: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  artistName: string;
  /** 考勤判定：breach / no_show / absent / late */
  verdict: string;
  /** 该场是否已被管理员豁免（#5：豁免不计入封禁累计，但记录保留） */
  waived?: boolean;
  /** 豁免原因（豁免时必填） */
  waiveReason?: string | null;
  /** 管理员人工标注的迟到/违约原因（#15，选填） */
  reason?: string | null;
}

/** 主播妆造封禁记录（全历史累计折算违约 ≥4 后被封禁，须管理员解除） */
export interface MakeupBanItem {
  id: string;
  nickname: string;
  sphId?: string;
  banReason?: string;
  bannedBy?: string;
  createdAt: string;
  /** 系统自动封禁行携带的违规场次明细 */
  violations?: MakeupBanViolation[];
}

/** 封禁列表响应 */
export interface MakeupBanListResponse {
  items: MakeupBanItem[];
}

/** 妆造主播履约台账单条违规/迟到记录（含已豁免场次） */
export interface MakeupStreamerLedgerRecord {
  bookingId: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  artistName: string;
  verdict: string;
  reason: string | null;
  waived: boolean;
  waivedBy: string | null;
  waiveReason: string | null;
  waiveImageUrl: string | null;
  waivedAt: string | null;
}

/** 妆造主播履约台账响应 */
export interface MakeupStreamerLedgerResponse {
  found: boolean;
  nickname: string;
  sphId: string;
  banned: boolean;
  bannedLabel: string;
  totalBreach: number;
  totalLate: number;
  banScore: number;
  records: MakeupStreamerLedgerRecord[];
}

/** 封禁折算违约数 = 违约次数 + floor(迟到次数 / 2) */
export function calcBanScore(breachCount: number, lateCount: number): number {
  return breachCount + Math.floor(lateCount / 2);
}

/**
 * 判定某妆造档位是否落在开播前 2 小时窗口内（窗口 = [开播-2h, 开播]）。
 * 与窗口有重叠且档位不晚于开播时刻的档位合法。
 */
export function isMakeupSlotAllowedForLiveStart(
  slotIndex: number,
  liveStartMinute: number,
): boolean {
  const range = MAKEUP_SLOT_MINUTES[slotIndex];
  if (!range) return true;
  const windowStart = liveStartMinute - 120;
  return range.end > windowStart && range.start <= liveStartMinute;
}

/**
 * 开播时刻对应的所有合法妆造档位序号。
 * 晚开播（不早于第一档开始）无满足档位时兜底放行最后一档；
 * 早于第一档开始（13:00 前，如早间场次）不存在任何开播前档位，不放行兜底——
 * 兜底会放出开播后 7-10 小时的无意义档位（2026-09-22 业务拍板：不允许），返回空。
 */
export function allowedMakeupSlotsForLiveStart(
  liveStartMinute: number,
): number[] {
  const slots = MAKEUP_SLOTS.filter(
    (s) =>
      typeof s.index === 'number' &&
      isMakeupSlotAllowedForLiveStart(s.index, liveStartMinute),
  ).map((s) => s.index as number);
  if (slots.length > 0) return slots;
  // 结果为空分两种情况：开播过早（早于第一档开始）无档可约；
  // 开播过晚（晚于所有档位窗口）才兜底放行最后一档
  const firstSlotStart = MAKEUP_SLOT_MINUTES[MAKEUP_SLOTS[0].index]?.start;
  if (firstSlotStart !== undefined && liveStartMinute < firstSlotStart) {
    return [];
  }
  const last = MAKEUP_SLOTS[MAKEUP_SLOTS.length - 1];
  return last ? [last.index as number] : [];
}

/**
 * 多场直播对应的合法妆造档位序号 = 各场窗口允许集合的**并集**（升序）。
 *
 * 当日有两场及以上直播预约时，档位落在**任一场**开播前 2 小时窗口内即可约
 * ——参见 `CONTEXT.md` 的「妆造档位窗口」。
 *
 * ⚠️ **逐场各自兜底，再取并集**，不是「整体为空才兜底」：后者会让
 * 「23:00 一场 + 11:00 一场」里的 23:00 那场失去它的兜底档位。
 * 单场入参时结果与 `allowedMakeupSlotsForLiveStart` 逐档一致（由
 * `test/unit/makeup-multi-live-window.spec.ts` 钉住）；空入参返回空数组。
 */
export function allowedMakeupSlotsForLiveStarts(
  liveStartMinutes: number[],
): number[] {
  const indexes = new Set<number>();
  for (const minute of liveStartMinutes) {
    for (const index of allowedMakeupSlotsForLiveStart(minute)) {
      indexes.add(index);
    }
  }
  return [...indexes].sort((a, b) => a - b);
}

/** 当日场次的开播小时列表 → `11:00、20:00`（提示行、档位 tooltip 与拒绝文案共用） */
export function formatLiveStartHours(liveStartHours: number[]): string {
  return liveStartHours.map((hour) => `${hour}:00`).join('、');
}

/**
 * 妆造档位越窗的拒绝文案。
 *
 * **前端提交前校验与服务端守卫共用这一份**：同一条规则在两处各写一遍，迟早会变成
 * 「页面这么说、接口那么说」——而这两句恰恰是同一个用户会先后看到的。
 *
 * @param liveStartHours 当日全部场次的开播小时（升序）
 * @param allowedSlotIndexes 各场窗口并集内的可选档位序号
 * @param options.isTrial 新人试播域：窗口依据的是试播排班，文案里点明「试播」
 */
export function formatMakeupSlotWindowMessage(
  liveStartHours: number[],
  allowedSlotIndexes: number[],
  options: { isTrial?: boolean } = {},
): string {
  const scope = options.isTrial ? '任一场试播开播' : '任一场开播';
  if (allowedSlotIndexes.length === 0) {
    return `当日${scope}时间过早（当日场次 ${formatLiveStartHours(
      liveStartHours,
    )}），不存在开播前的妆造档位，无法预约妆造`;
  }
  return `妆造档位需落在当日${scope}前 2 小时内（当日场次 ${formatLiveStartHours(
    liveStartHours,
  )}），可选档位：${allowedSlotIndexes.map((i) => getMakeupSlotName(i)).join('、')}`;
}

/**
 * 判定妆造预约取消是否构成「爽约」（不足2小时取消）。
 * 规则：若当前时间距离档位开化起始时间不足 120 分钟（或已过档位起始时间），视为爽约。
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param slotIndex 档位序号 1-5
 * @param nowMs 可选，当前时间戳（用于单测确定性时间注入）
 */
export function isMakeupCancelNoShow(
  bookingDate: string,
  slotIndex: number,
  nowMs?: number,
): boolean {
  const startMinute = MAKEUP_SLOT_START_MINUTES[slotIndex];
  if (startMinute === undefined) return false;
  const hour = Math.floor(startMinute / 60);
  const minute = startMinute % 60;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
  const slotDate = new Date(`${bookingDate}T${timeStr}+08:00`);
  const slotTimestamp = slotDate.getTime();
  const currentTimestamp = nowMs ?? Date.now();
  const diffMinutes = (slotTimestamp - currentTimestamp) / (60 * 1000);
  return diffMinutes < 120;
}

/**
 * 判断妆造预约时段是否已结束（过期不可取消）
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param slotIndex 档位序号 1-5
 * @param nowMs 当前时间戳（可选，默认当前系统时间）
 */
export function isMakeupBookingEnded(
  bookingDate: string,
  slotIndex: number,
  nowMs?: number,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) return false;
  const current = nowMs ? new Date(nowMs) : new Date();
  const range = MAKEUP_SLOT_MINUTES[slotIndex];
  if (!range) return false;
  const endHour = Math.floor(range.end / 60);
  const endMinute = range.end % 60;
  const endIso = `${bookingDate}T${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}:00+08:00`;
  const endTime = new Date(endIso).getTime();
  return current.getTime() >= endTime;
}

/**
 * 妆造档位是否已开始（创建侧守卫：进行中/已过的档位不可约）。
 * 边界：当前时刻 >= 档位开始时刻即视为已开始（北京时间 +08:00）；
 * 与取消侧 isMakeupBookingEnded（按结束时刻）刻意区分。
 * @param bookingDate 预约日期 YYYY-MM-DD
 * @param slotIndex 档位序号 1-5
 * @param nowMs 当前时间戳（可选，默认当前系统时间，单测注入用）
 */
export function isMakeupSlotStarted(
  bookingDate: string,
  slotIndex: number,
  nowMs?: number,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) return false;
  const range = MAKEUP_SLOT_MINUTES[slotIndex];
  if (!range) return false;
  const startHour = Math.floor(range.start / 60);
  const startMinute = range.start % 60;
  const startIso = `${bookingDate}T${String(startHour).padStart(2, '0')}:${String(startMinute).padStart(2, '0')}:00+08:00`;
  const startTime = new Date(startIso).getTime();
  const current = nowMs ?? Date.now();
  return current >= startTime;
}


