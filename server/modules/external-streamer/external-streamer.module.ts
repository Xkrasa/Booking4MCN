import { Module } from '@nestjs/common';
import { LocalStreamerModule } from '@server/modules/local-streamer/local-streamer.module';
import { ExternalStreamerService } from './external-streamer.service';
import { ExternalStreamerController } from './external-streamer.controller';

@Module({
  imports: [LocalStreamerModule],
  controllers: [ExternalStreamerController],
  providers: [ExternalStreamerService],
  exports: [ExternalStreamerService],
})
export class ExternalStreamerModule {}
