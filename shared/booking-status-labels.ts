/** 预约状态 → 通知展示中文（与 client/src/components/status-dot.tsx 的 STATUS_CONFIG 对齐） */
export const BOOKING_STATUS_LABELS: Record<string, string> = {
  confirmed: '已确认',
  pending_approval: '待审批',
  replaced: '被替换',
  cancelled: '已取消',
};

/** 状态映射，未知值（如「待预约」「新建」或拼了主播名的长文案）原样返回 */
export function toBookingStatusLabel(status: string): string {
  return BOOKING_STATUS_LABELS[status] ?? status;
}
