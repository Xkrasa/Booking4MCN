/**
 * 取消原因展示归一（前后端共享）。
 * 原始值保留在数据中不改写，仅展示层归一；未命中词表的原文透出。
 */

/** 归一映射：管理员手动取消/强制取消 → 统一展示为「管理员取消」 */
export const CANCEL_REASON_LABELS: Record<string, string> = {
  管理员手动取消: '管理员取消',
  管理员强制取消: '管理员取消',
};

/** 展示归一：命中词表映射为统一文案，未命中原文透出 */
export function normalizeCancelReason(
  reason: string | null | undefined,
): string {
  if (!reason) return '';
  return CANCEL_REASON_LABELS[reason] ?? reason;
}
