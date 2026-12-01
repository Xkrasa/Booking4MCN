/**
 * 审计日志领域类型
 *
 * 说明：`booking_audit_log` 表由平台数据模型（DDL）创建，schema.ts 为自动生成不可手改。
 * 存储实现直接基于 drizzle（见 audit.service.ts）。
 */

export type AuditAction =
  | 'booking.create'
  | 'booking.update'
  | 'booking.cancel'
  | 'booking.delete'
  | 'makeup.cancel'
  | 'makeup.attendance'
  | 'maintenance.create'
  | 'maintenance.update'
  | 'maintenance.delete'
  | 'ban.create'
  | 'ban.revoke'
  /** 单场违约豁免（#5）：该场不计入封禁累计，记录保留 */
  | 'ban.waive'
  /** 名册：人员在职状态变更（停用/恢复） */
  | 'staff.status.change'
  /** 名册：角色授予/停用/改域内标识 */
  | 'staff.role.change'
  /** 名册：人员资料变更（姓名、open_id、标记已处理） */
  | 'staff.update'
  | 'account.create'
  | 'account.status.change'
  | 'account.password.reset'
  | 'account.password.change'
  /** 资源（直播间 / 化妆间）：新增、改名、启用停用、排序 */
  | 'resource.update'
  | 'other';

export interface AuditLog {
  id: string;
  /**
   * 被审计的**实体 id**。
   *
   * 列名是 `booking_id`（表的历史命名），但实际承载的是「这条日志关于哪个实体」：
   * 预约相关的写操作放预约 id，名册相关的写操作放 `staff.id`。
   * 因此 `listByBooking(staffId)` 也能取到某人的名册变更历史。
   */
  bookingId: string;
  actorId: string;
  actorName?: string;
  action: AuditAction;
  beforeState?: unknown;
  afterState?: unknown;
  reason?: string;
  /** 与 Outbox 的 idempotencyKey 关联，形成完整链路 */
  traceId?: string;
  createdAt: number;
}
