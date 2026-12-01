import { Module } from '@nestjs/common';
import { NotificationModule } from '@server/modules/notification/notification.module';
import { ErrorDigestService } from './error-digest.service';
import { ErrorDigestAutomationService } from './error-digest.automation';

@Module({
  imports: [NotificationModule],
  providers: [ErrorDigestService, ErrorDigestAutomationService],
  exports: [ErrorDigestService],
})
export class ErrorDigestModule {}
