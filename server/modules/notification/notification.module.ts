import { Module } from '@nestjs/common';
import { OutboxService } from './outbox.service';
import { OutboxWorker } from './outbox.worker';
import { OutboxController } from './outbox.controller';
import { FeishuOutboxDispatcher } from './feishu-outbox.dispatcher';
import { InAppNotificationService } from './in-app-notification.service';
import { InAppNotificationController } from './in-app-notification.controller';
import { SendFeishuMessageModule } from '@server/plugins/send-feishu-message/send-feishu-message.module';
import { FeishuSheetModule } from '@server/modules/feishu-sheet/feishu-sheet.module';
import { FeishuOpenIdResolver } from './feishu-open-id-resolver';

@Module({
  imports: [SendFeishuMessageModule, FeishuSheetModule],
  controllers: [OutboxController, InAppNotificationController],
  providers: [
    OutboxService,
    OutboxWorker,
    FeishuOutboxDispatcher,
    FeishuOpenIdResolver,
    InAppNotificationService,
  ],
  exports: [OutboxService, OutboxWorker, FeishuOpenIdResolver, InAppNotificationService],
})
export class NotificationModule {}
