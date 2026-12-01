import { Module } from '@nestjs/common';
import { OutboxService } from './outbox.service';
import { OutboxWorker } from './outbox.worker';
import { OutboxController } from './outbox.controller';
import { FeishuOutboxDispatcher } from './feishu-outbox.dispatcher';
import { SendFeishuMessageModule } from '@server/plugins/send-feishu-message/send-feishu-message.module';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { FeishuOpenIdResolver } from './feishu-open-id-resolver';

@Module({
  imports: [SendFeishuMessageModule, FeishuSheetModule],
  controllers: [OutboxController],
  providers: [
    OutboxService,
    OutboxWorker,
    FeishuOutboxDispatcher,
    FeishuOpenIdResolver,
  ],
  exports: [OutboxService, OutboxWorker, FeishuOpenIdResolver],
})
export class NotificationModule {}
