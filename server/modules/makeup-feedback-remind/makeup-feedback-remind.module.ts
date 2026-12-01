import { Module } from '@nestjs/common';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { MakeupFeedbackRemindAutomationService } from './makeup-feedback-remind.automation';

@Module({
  imports: [FeishuSheetModule],
  providers: [MakeupFeedbackRemindAutomationService],
})
export class MakeupFeedbackRemindModule {}
