import { Module } from '@nestjs/common';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { DebugFeedbackRemindAutomationService } from './debug-feedback-remind.automation';

@Module({
  /** 提醒走出箱（自带幂等键与重试退避），因此只需要通知模块 */
  imports: [NotificationModule],
  providers: [DebugFeedbackRemindAutomationService],
})
export class DebugFeedbackRemindModule {}
