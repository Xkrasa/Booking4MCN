import { Module } from '@nestjs/common';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { BookingOpenNotifyAutomationService } from './booking-open-notify.automation';

@Module({
  imports: [FeishuSheetModule],
  providers: [BookingOpenNotifyAutomationService],
})
export class BookingOpenNotifyModule {}
