/**
 * 按接收人的发送节流。
 *
 * 飞书对同一用户的消息限频是 5 QPS。批量预约会在 1-2 秒内给同一接收人连发多条，
 * 单靠 outbox 指数退避救不回来——重试批次仍是同批连发，每轮都重新撞限流。
 * 这里把相邻两条消息摊开到 300ms，单个接收人不超过约 3.3 条/秒。
 *
 * 状态保存在进程内，依赖单实例部署（当前即单实例）；多实例需改为共享存储。
 */

export const MIN_SEND_INTERVAL_MS = 300;

export class FeishuSendThrottle {
  private readonly lastSentAt = new Map<string, number>();

  /** 等到所有接收人都满足最小间隔；调用方随后立即发起一次发送 */
  async waitTurn(receivers: string[]): Promise<void> {
    const now = Date.now();
    let waitMs = 0;
    for (const receiver of receivers) {
      const last = this.lastSentAt.get(receiver) ?? 0;
      waitMs = Math.max(waitMs, last + MIN_SEND_INTERVAL_MS - now);
    }
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const sentAt = Date.now();
    if (this.lastSentAt.size > 500) this.lastSentAt.clear();
    for (const receiver of receivers) this.lastSentAt.set(receiver, sentAt);
  }
}
