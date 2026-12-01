import { Module } from '@nestjs/common';
import { StorageController } from './storage.controller';
import {
  AbandonedUploadCleanupService,
  FileAccessService,
  UploadRateLimitGuard,
  UploadReservationInterceptor,
} from './file-access.service';

@Module({
  controllers: [StorageController],
  providers: [
    FileAccessService,
    UploadRateLimitGuard,
    UploadReservationInterceptor,
    AbandonedUploadCleanupService,
  ],
})
export class StorageModule {}
