import {
  DEBUG_LATE_GRACE_MINUTES,
  getDebugSlotEndMs,
  type DebugAttribution,
  type DebugVerdict,
} from './debug-booking';

/**
 * 调试的**履约判定**：已调试 / 待确认 / 计不计爽约 / 反馈是否超时 / 迟到是否在宽限内。
 *
 * 为什么独立成文件：这一组是纯判定（输入是读出来的行字段，输出是布尔），
 * 与档期几何、人群、封禁、优先规则没有耦合；而它们又是运营被罚/不被罚的唯一依据，
 * 值得单独一屏看完，而不是埋在千行文件中间。
 *
 * 依赖方向：本文件 import `debug-booking` 的档位结束时刻与宽限常量；
 * `debug-booking` 只在文件末尾 `export *` 本文件，不反向 import 具体符号。
 */
/** 是否已调试（正常或迟到）——24 小时超时清单仍据此统计 */
export function isDebugged(verdict: DebugVerdict | null | undefined): boolean {
  return verdict === 'normal' || verdict === 'late';
}

/**
 * 运营是否需要为该调试预约上传反馈：
 * 只要调试师尚未确认为「未调试」（即待确认 / 已调试 / 迟到），运营均须上传反馈；
 * 确认为「未调试」后免除反馈义务。
 */
export function requiresDebugFeedback(
  verdict: DebugVerdict | null | undefined,
): boolean {
  return verdict !== 'undebugged';
}

/**
 * 该预约当前是否处于「待反馈阻塞」状态：
 * 非终态（confirmed）且未确认未调试、且尚未上传完整反馈时为 true（不论档期是否已结束或调试师是否确认）。
 */
export function isDebugFeedbackPending(input: {
  status: string;
  verdict: DebugVerdict | null | undefined;
  feedbackImage?: string | null;
  feedbackGrade?: string | null;
}): boolean {
  if (input.status !== 'confirmed') return false;
  if (!requiresDebugFeedback(input.verdict)) return false;
  return !(
    Boolean(input.feedbackImage?.trim()) && Boolean(input.feedbackGrade?.trim())
  );
}

/** 该档期是否为「待确认」（调试师尚未作出调试确认） */
export function isAwaitingConfirmation(
  verdict: DebugVerdict | null | undefined,
): boolean {
  return !verdict;
}

/**
 * 是否计入运营爽约：未调试 且 责任归属为主播未到场。
 * 迟到但完成调试、调试师未到场、不可抗力、其他 均**不计**爽约。
 */
export function countsAsNoShow(
  verdict: DebugVerdict | null | undefined,
  attribution: DebugAttribution | null | undefined,
): boolean {
  return verdict === 'undebugged' && attribution === 'streamer_absent';
}

/**
 * 未调试但可免责（调试师未到场／不可抗力）→ 转「待补约」：
 * 不计爽约，由运营自行重新预约，系统不预留档期。
 */
export function isExcusedMiss(
  verdict: DebugVerdict | null | undefined,
  attribution: DebugAttribution | null | undefined,
): boolean {
  return (
    verdict === 'undebugged' &&
    (attribution === 'technician_absent' || attribution === 'force_majeure')
  );
}

/* ============================================================
 * 调试反馈与反馈挂起
 * ============================================================ */

/** 调试完成后由运营上传的评价 */
export type DebugFeedbackGrade = 'excellent' | 'good' | 'needs_improvement';

export const DEBUG_FEEDBACK_GRADES: readonly DebugFeedbackGrade[] = [
  'excellent',
  'good',
  'needs_improvement',
];

export const DEBUG_FEEDBACK_GRADE_LABELS: Record<DebugFeedbackGrade, string> = {
  excellent: '优秀',
  good: '良好',
  needs_improvement: '待改进',
};

export function isDebugFeedbackGrade(
  value: string,
): value is DebugFeedbackGrade {
  return (DEBUG_FEEDBACK_GRADES as readonly string[]).includes(value);
}

/** 反馈义务窗口：档期结束后 24 小时 */
export const DEBUG_FEEDBACK_WINDOW_MS = 24 * 3600000;

/** 反馈上传截止时刻（基准 = 档期**结束**时刻，不是调试确认时刻） */
export function getDebugFeedbackDeadlineMs(
  bookingDate: string,
  slotIndex: number,
): number | null {
  const endMs = getDebugSlotEndMs(bookingDate, slotIndex);
  return endMs === null ? null : endMs + DEBUG_FEEDBACK_WINDOW_MS;
}

/** 是否已具备完整的调试反馈（照片与评价为必填，建议为选填） */
export function hasDebugFeedback(input: {
  feedbackImage?: string | null;
  feedbackGrade?: string | null;
}): boolean {
  return (
    Boolean(input.feedbackImage?.trim()) && Boolean(input.feedbackGrade?.trim())
  );
}

/**
 * 调试反馈是否已超时未上传。
 * 只有「已调试」的档期才有反馈义务——未调试（含调试师未到场、不可抗力）不产生义务，
 * 因此也不会触发反馈挂起。
 */
export function isDebugFeedbackOverdue(
  input: {
    bookingDate: string;
    slotIndex: number;
    verdict: DebugVerdict | null | undefined;
    feedbackImage?: string | null;
    feedbackGrade?: string | null;
  },
  nowMs?: number,
): boolean {
  if (!isDebugged(input.verdict)) return false;
  if (hasDebugFeedback(input)) return false;
  const deadline = getDebugFeedbackDeadlineMs(input.bookingDate, input.slotIndex);
  if (deadline === null) return false;
  return (nowMs ?? Date.now()) > deadline;
}

/* ============================================================
 * 调试确认（档期结束后由调试师作出）
 * ============================================================ */

/**
 * 调试确认的告警时限：档期结束后 24 小时仍未作出调试确认，即在管理端高亮。
 * 与反馈义务窗口同口径（同一个 24 小时），便于理解。
 */
export function getDebugConfirmAlertMs(
  bookingDate: string,
  slotIndex: number,
): number | null {
  const endMs = getDebugSlotEndMs(bookingDate, slotIndex);
  return endMs === null ? null : endMs + DEBUG_FEEDBACK_WINDOW_MS;
}

/**
 * 是否已超过调试确认的告警时限（档期已结束且 24 小时后仍未确认）。
 *
 * ⚠️ 只用于**管理端高亮与提示**，不产生任何封禁判定——爽约计数必须基于已确认的事实（ADR-0003）。
 * 调试师始终不确认时，该档期停在「待确认」，既不计爽约也不产生反馈义务。
 */
export function isDebugConfirmationOverdue(
  input: {
    bookingDate: string;
    slotIndex: number;
    verdict?: DebugVerdict | null;
  },
  nowMs?: number,
): boolean {
  if (!isAwaitingConfirmation(input.verdict)) return false;
  const alertMs = getDebugConfirmAlertMs(input.bookingDate, input.slotIndex);
  if (alertMs === null) return false;
  return (nowMs ?? Date.now()) > alertMs;
}

/**
 * 迟到分钟数是否落在宽限区间（≤15 分钟）。
 * ⚠️ 超过宽限区间**同样不计爽约**（只要最终完成了调试）——它只影响留痕的醒目程度，
 * 不构成爽约计数依据（八(二) 的落点是"迟到超过 15 分钟**仍未到场**"）。
 */
export function isDebugLateWithinGrace(lateMinutes?: number | null): boolean {
  return (lateMinutes ?? 0) <= DEBUG_LATE_GRACE_MINUTES;
}
