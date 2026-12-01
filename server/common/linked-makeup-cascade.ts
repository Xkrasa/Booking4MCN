import { and, eq } from 'drizzle-orm';
import { makeupBooking } from '@server/database/schema';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import type { BookingExecutor } from './booking-lock';
import { enqueueAppointmentStatusNotification } from './booking-status-notify';

/**
 * 级联取消关联妆造预约（验收票 02）。
 *
 * 「关联」= `makeup_booking.linked_live_booking_id` 外键（只在原子联动创建时写入）。
 * 用户取消路径原有此语义；**置换 / 管理员强删 / 管理员改时段**三条路径此前缺失，
 * 联动妆造残留 confirmed、继续占用化妆间档位成为孤儿。审批驳回不在此列——
 * linked 外键只可能挂在 combined（恒 confirmed）来源的预约上，pending_approval
 * 无关联妆造可连带（二轮复核收窄，见验收票 02）。
 *
 * executor 允许事务句柄：置换路径在 claim 事务内调用，级联随事务回滚。
 * 通知由调用方负责（各路径的接收人语义不同：用户取消发自己、置换发被替换方、
 * 管理员动作发原提交人）。
 */
export interface LinkedMakeupCancelled {
  id: string;
  associatedNickname: string | null;
  associatedSphId: string | null;
  bookedBy: string | null;
}

export async function cancelLinkedMakeupBookings(
  executor: BookingExecutor,
  liveBookingId: string,
  cancelReason: string,
  actorId: string,
): Promise<LinkedMakeupCancelled[]> {
  return executor
    .update(makeupBooking)
    .set({
      status: 'cancelled',
      cancelReason,
      updatedAt: new Date(),
      updatedBy: actorId,
    })
    .where(
      and(
        eq(makeupBooking.linkedLiveBookingId, liveBookingId),
        eq(makeupBooking.status, 'confirmed'),
      ),
    )
    .returning({
      id: makeupBooking.id,
      associatedNickname: makeupBooking.associatedNickname,
      associatedSphId: makeupBooking.associatedSphId,
      bookedBy: makeupBooking.bookedBy,
    });
}

/**
 * 级联取消的通知（单源——review P1-1.1 + P2-2.1）：
 * 收件人 = 联动妆造的**原提交人**（bookedBy），缺省回退 fallbackReceiverId
 * （用户自行取消时两者恒相同；管理员代删时 bookedBy 才是应通知的人）。
 * 三条路径共用此拼装，outbox topic/payload 格式变更只改这一处。
 */
export async function notifyMakeupCancelled(
  outbox: Pick<OutboxService, 'enqueue'>,
  rows: LinkedMakeupCancelled[],
  fallbackReceiverId?: string,
  /** 事务执行器：传入时消息随事务提交/回滚（直播取消路径使用） */
  executor?: BookingExecutor,
): Promise<void> {
  for (const row of rows) {
    const receiver = row.bookedBy ?? fallbackReceiverId;
    if (!receiver) continue;
    await enqueueAppointmentStatusNotification(
      outbox,
      {
        appointmentId: row.id,
        oldStatus: 'confirmed',
        newStatus: 'cancelled',
        receivers: [receiver],
        streamer: { nickname: row.associatedNickname, sphId: row.associatedSphId },
      },
      executor,
    );
  }
}
