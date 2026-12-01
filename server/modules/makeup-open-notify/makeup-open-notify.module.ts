import { Module } from '@nestjs/common';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { MakeupOpenNotifyAutomationService } from './makeup-open-notify.automation';

@Module({
  imports: [FeishuSheetModule],
  providers: [MakeupOpenNotifyAutomationService],
})
export class MakeupOpenNotifyModule {}
