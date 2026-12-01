import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OutboxService } from './outbox.service';
import { OutboxDispatcher } from './outbox.types';

/**
 * Outbox 定时投递 Worker：每 15s 轮询一次到期待投递的消息。
 * 投递器（dispatcher）由业务模块注入（如飞书通知），默认空实现仅记录日志。
 */
@Injectable()
export class OutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly outboxService: OutboxService) {}

  /** 业务模块可覆盖此投递器（如接入飞书消息/Webhook） */
  setDispatcher(dispatcher: OutboxDispatcher): void {
    this.dispatcher = dispatcher;
  }

  private dispatcher: OutboxDispatcher = async (message) => {
    this.logger.log(`[默认投递器] 未配置实际投递，跳过：${message.topic} (${message.id})`);
  };

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, 15_000);
    this.logger.log('OutboxWorker 已启动（每 15s 轮询）');
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.logger.log('OutboxWorker 已停止');
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const processed = await this.outboxService.processDue(this.dispatcher);
      if (processed > 0) {
        this.logger.log(`本轮投递 ${processed} 条 outbox 消息`);
      }
    } catch (err) {
      this.logger.error(`outbox 轮询异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.running = false;
    }
  }
}
