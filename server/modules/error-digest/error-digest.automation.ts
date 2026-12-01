import { Logger } from '@nestjs/common';
import { Automation, BindTrigger } from '@server/platform';
import { ErrorDigestService } from './error-digest.service';

/**
 * 每日错误日报自动化
 *
 * 触发名（平台 cron 触发器，Asia/Shanghai）：
 *   daily_error_digest → cron 0 9,13 * * *
 *
 * 聚合 runtime_error_log 中未推送的运行时错误（全局异常过滤器落库的
 * HTTP 未处理异常 + outbox 通知死信），经 outbox feishu.openapi_text
 * 通道推送飞书消息给管理员。
 */
@Automation()
export class ErrorDigestAutomationService {
  private readonly logger = new Logger(ErrorDigestAutomationService.name);

  constructor(private readonly errorDigestService: ErrorDigestService) {}

  @BindTrigger('daily_error_digest')
  async runDailyDigest() {
    this.logger.log('开始执行每日错误日报');
    try {
      await this.errorDigestService.runDailyDigest();
      this.logger.log('每日错误日报执行完成');
    } catch (error) {
      let cause: unknown = error;
      const causeMessages: string[] = [];
      for (let depth = 0; depth < 4 && cause && typeof cause === 'object'; depth += 1) {
        const c = cause as { message?: unknown; code?: unknown; cause?: unknown };
        if (typeof c.message === 'string') {
          causeMessages.push(`${String(c.code ?? '')} ${c.message}`.trim());
        }
        cause = c.cause;
      }
      this.logger.error(
        `每日错误日报执行失败：${causeMessages.join(' | ')}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
