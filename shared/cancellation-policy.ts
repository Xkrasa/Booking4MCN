/**
 * 取消预约的统一「决策规则」（裁定与理由见 `docs/adr/0012`）。
 *
 * ADR-0006：三域共享的是规则，不是流程。各域取消流程仅把第一步的
 * 「存在性 / 状态 / 已过 / 权限」判定替换为调用本函数，后续级联
 * （直播重评估调试预约、妆造释放档位与考勤、调试写审计）各自保留。
 *
 * 规则（经三域行为盘点校准，替代原设想）：
 * - ended 对所有人拒绝。管理员清理已过预约的实操入口是既有强删端点
 *   （直播/妆造），不在用户侧取消路径；调试域管理员豁免「已开始」，
 *   由调用方传 isEnded=false 表达，本函数不感知域。
 * - 管理员不判违约：违约/考勤写入由各域在决策放行后自行决定，
 *   现状三域管理员路径均不写（妆造 `!isAdmin && isMakeupCancelNoShow`、
 *   调试不写爽约、直播用户路径无管理员分支）。
 * - 判定顺序固定：不存在 → 状态不可取消 → 已过 → 无权限。
 *
 * ⚠️ 有意的顺序变更（裁定见 `docs/adr/0012`，勿无声改回）：
 *   接线前直播域是「已过先于状态」，故「已过且非活跃」的请求回的是
 *   「该预约时段已过，不允许取消」；本函数把状态判定提到前面后，同一请求
 *   改回「当前预约状态不可取消」。裁定为**接受**——已过且非活跃的预约本就
 *   无取消意义，且「先看状态再看时间」更合直觉。断言见
 *   `test/unit/cancellation-policy.spec.ts` 的「已过 + 非活跃」一节。
 *
 * ⚠️ 拒绝文案**不按角色分叉**（裁定见 `docs/adr/0012`）：
 *   `slot_ended` 用各域既有原文，**不**区分「给管理员的强删入口指引」与
 *   「给运营的现状文案」——三域只有一条共享文案，无法同时满足两者。
 *   「管理员怎么清理已过预约」由 `CONTEXT.md` 的「取消」词条与强删端点注释承担，
 *   不要求拒绝文案自证入口。
 */

export type CancelDenialReason =
  | 'not_found'
  | 'wrong_status'
  | 'slot_ended'
  | 'no_permission';

export type CancelDecision =
  | { allowed: true }
  | { allowed: false; reason: CancelDenialReason };

/**
 * 拒绝分支的类型守卫。本仓服务端编译为 `strict: false`，
 * 布尔判别式的 `!decision.allowed` 收窄不可靠，调用方一律用本守卫。
 */
export function isCancelDenied(
  decision: CancelDecision,
): decision is Extract<CancelDecision, { allowed: false }> {
  return !decision.allowed;
}

/**
 * 入参形状与设计稿不同（**有意的可接受偏离**）。
 *
 * 早期设计稿与原任务单对入参形状的示意不一：前者示意是
 * `{ status, isOwnerOrResponsible, isAdmin, isEnded }`；而本工作项的**工单 02** 写的是
 * `{ status, activeStatuses: readonly string[], isOwnerOrResponsible, isAdmin, isEnded }`
 * ——多一个 `activeStatuses`（该字段只出现在工单里，spec 正文与源头报告都没有）。
 *
 * 本实现把这两者一起收成 `exists` + `isActive`：
 * - `isActive` 取代 `status` + `activeStatuses`：「哪些状态算活跃」的域语义留在调用方，
 *   共享层不感知域 —— 更贴合 ADR-0006；
 * - `exists` 保留「记录不存在」这一决策分支（各域仍在调用前做 NotFound 前置校验，
 *   该分支当前不可达；保留是为了规则完整）。
 */
export interface CancelDecisionInput {
  exists: boolean;
  /** status 属于该域的活跃状态集合 */
  isActive: boolean;
  /**
   * 时段是否已过/已开始。各域用自己的 is*BookingEnded / isDebugSlotStarted 计算；
   * 调试域管理员豁免时由调用方传 false。
   */
  isEnded: boolean;
  /** bookedBy 本人 / 预约时运营快照 / 数仓现任责任运营（isResponsibleBookingOwner 口径） */
  isOwnerOrResponsible: boolean;
  isAdmin: boolean;
}

export function resolveCancelDecision(input: CancelDecisionInput): CancelDecision {
  if (!input.exists) {
    return { allowed: false, reason: 'not_found' };
  }
  if (!input.isActive) {
    return { allowed: false, reason: 'wrong_status' };
  }
  if (input.isEnded) {
    return { allowed: false, reason: 'slot_ended' };
  }
  if (!input.isAdmin && !input.isOwnerOrResponsible) {
    return { allowed: false, reason: 'no_permission' };
  }
  return { allowed: true };
}
