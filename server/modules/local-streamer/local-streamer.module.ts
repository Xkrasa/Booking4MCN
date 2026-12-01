import { Module } from '@nestjs/common';
import { LocalStreamerController } from './local-streamer.controller';
import { LocalStreamerService } from './local-streamer.service';

@Module({
  controllers: [LocalStreamerController],
  providers: [LocalStreamerService],
  exports: [LocalStreamerService],
})
export class LocalStreamerModule {}
