import { Injectable, Logger } from '@nestjs/common';
import type { SendFeishuMessageForAppointmentStatusChangeOneInput } from '@shared/plugin-types';
import { postWebhook } from '@server/common/webhook-security';

export const SEND_FEISHU_MESSAGE_PLUGIN_INSTANCE_ID =
  'send_feishu_message_for_appointment_status_change_1';

export const SEND_FEISHU_MESSAGE_ACTION_KEY = 'send_feishu_message';

/**
 * 预约状态变更通知 Helper（开源版适配器）：
 * 移除平台 CapabilityService 强绑定；若配置了 `NOTIFICATION_WEBHOOK_URL` 则
 * 通过 HTTP POST 转发通知事件，否则记录结构化日志并返回成功。
 */
@Injectable()
export class SendFeishuMessageHelper {
  private readonly logger = new Logger(SendFeishuMessageHelper.name);

  async sendNotification(
    params: SendFeishuMessageForAppointmentStatusChangeOneInput,
  ): Promise<boolean> {
    const webhookUrl = (process.env.NOTIFICATION_WEBHOOK_URL ?? '').trim();
    if (!webhookUrl) {
      this.logger.log(`[通知事件] appointmentId=${params.appointment_id} oldStatus=${params.old_status} newStatus=${params.new_status} receiverCount=${params.receiver_users.length}`);
      return true;
    }

    await postWebhook(webhookUrl, {
      event: 'booking.status_changed',
      payload: params,
    });
    return true;
  }
}
