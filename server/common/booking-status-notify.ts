import type { SqlExecutor } from '@server/common/booking-lock';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import { toBookingStatusLabel } from '@shared/booking-status-labels';

export interface AppointmentStatusNotifyInput {
  appointmentId: string;
  oldStatus: string;
  newStatus: string;
  receivers: string[];
  streamer?: { nickname?: string | null; sphId?: string | null };
  /** 可选覆盖幂等键；缺省按 `appointment_status:<id>:<newStatus>:<receivers>` 确定性派生 */
  idempotencyKey?: string;
}

/**
 * 预约状态变更飞书通知（`feishu.appointment_status`）唯一构建与入队入口。
 *
 * 统一完成：空收件人跳过、中英文状态归一化、`streamer_*` 空值不写字段、
 * 以及强制派生确定性 `idempotencyKey`（防止重试/双路径推重复卡片）。
 */
export async function enqueueAppointmentStatusNotification(
  outbox: Pick<OutboxService, 'enqueue'>,
  input: AppointmentStatusNotifyInput,
  executor?: SqlExecutor,
): Promise<void> {
  if (input.receivers.length === 0) return;
  // 主播字段仅在非空时写入，保持 payload jsonb 干净（存量无字段消息由模板容错渲染）
  const payload = {
    appointment_id: input.appointmentId,
    old_status: toBookingStatusLabel(input.oldStatus),
    new_status: toBookingStatusLabel(input.newStatus),
    receiver_users: input.receivers,
    ...(input.streamer?.nickname ? { streamer_nickname: input.streamer.nickname } : {}),
    ...(input.streamer?.sphId ? { streamer_sph_id: input.streamer.sphId } : {}),
  };
  const idempotencyKey =
    input.idempotencyKey ??
    `appointment_status:${input.appointmentId}:${input.newStatus}:${input.receivers.join(',')}`;
  await outbox.enqueue(
    'feishu.appointment_status',
    payload,
    { relatedBookingId: input.appointmentId, idempotencyKey },
    executor,
  );
}
