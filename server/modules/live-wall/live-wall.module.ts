import { Module } from '@nestjs/common';
import { LiveWallController } from './live-wall.controller';
import { LiveWallService } from './live-wall.service';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';

@Module({
  imports: [ExternalStreamerModule],
  controllers: [LiveWallController],
  providers: [LiveWallService],
})
export class LiveWallModule {}
