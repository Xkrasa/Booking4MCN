import { Module } from '@nestjs/common';
import { StreamerScoreController } from './streamer-score.controller';
import { StreamerScoreService } from './streamer-score.service';
import { StreamerScoreAutomationService } from './streamer-score.automation';
import { ExternalStreamerModule } from '@server/modules/external-streamer/external-streamer.module';

@Module({
  imports: [ExternalStreamerModule],
  controllers: [StreamerScoreController],
  providers: [StreamerScoreService, StreamerScoreAutomationService],
  exports: [StreamerScoreService],
})
export class StreamerScoreModule {}
