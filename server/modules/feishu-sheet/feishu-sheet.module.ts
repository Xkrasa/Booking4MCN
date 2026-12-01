import { Module } from '@nestjs/common';
import { FeishuSheetService } from './feishu-sheet.service';

@Module({
  providers: [FeishuSheetService],
  exports: [FeishuSheetService],
})
export class FeishuSheetModule {}
