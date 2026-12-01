import { Logger } from '@nestjs/common';
import { Automation, BindTrigger } from '@server/platform';
import { StreamerScoreService } from './streamer-score.service';

@Automation()
export class StreamerScoreAutomationService {
  private readonly logger = new Logger(StreamerScoreAutomationService.name);

  constructor(private readonly streamerScoreService: StreamerScoreService) {}

  /**
   * 数仓更新探查：cron 在 10:00-15:30 每 30 分钟触发一次，
   * 代码按 90 分钟节流；探查到数仓数据更新才拉取同步评分表与周流水表。
   */
  @BindTrigger('daily_streamer_score_update')
  async probeWarehouseUpdate() {
    this.logger.log('数仓更新探查任务触发');
    // 探查主体后台执行：平台触发器对 handler 有 10 秒 dispatch 超时，
    // 数仓签名查询偶发慢会报 500002598；节流字段在探查开始时落库，不影响后续触发去重。
    void this.streamerScoreService.probeWarehouseAndSync().catch((error: unknown) => {
      this.logger.error(
        '数仓更新探查任务失败',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }
}
