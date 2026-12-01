import {
  MAX_RETRY_BACKOFF_MS,
  MIN_RATE_LIMIT_BACKOFF_MS,
  computeRetryBackoff,
  isRateLimitFailure,
} from '@server/modules/notification/outbox-rate-limit';

/**
 * 飞书限流（11247 / 99991400）失败的重试节奏。
 *
 * 背景：2026-11-13 批量预约通知在 1-2 秒内给同一接收人连发 7 条，撞上飞书
 * 同用户 5 QPS 限制；原有 60s 起步的退避不足以避开限流窗口，5 次机会用尽进死信。
 */
describe('isRateLimitFailure', () => {
  it('识别飞书限流错误码与文案', () => {
    expect(
      isRateLimitFailure(
        new Error('插件执行失败: send message to users failed, code=11247, msg=frequency limit'),
      ),
    ).toBe(true);
    expect(isRateLimitFailure(new Error('99991400 request trigger frequency limit'))).toBe(true);
    expect(isRateLimitFailure(new Error('batch send rate limit exceeded'))).toBe(true);
  });

  it('普通失败不算限流', () => {
    expect(isRateLimitFailure(new Error('invalid receive_id'))).toBe(false);
    expect(isRateLimitFailure('Network Error')).toBe(false);
    expect(isRateLimitFailure(undefined)).toBe(false);
  });
});

describe('computeRetryBackoff', () => {
  it('常规失败保持 2^attempts*30s', () => {
    expect(computeRetryBackoff(1, new Error('Network Error'))).toBe(60_000);
    expect(computeRetryBackoff(2, new Error('Network Error'))).toBe(120_000);
  });

  it('限流失败最小 5 分钟，逐次拉长', () => {
    const limit = new Error('code=11247 frequency limit');
    expect(computeRetryBackoff(1, limit)).toBe(MIN_RATE_LIMIT_BACKOFF_MS);
    expect(computeRetryBackoff(2, limit)).toBe(10 * 60_000);
    expect(computeRetryBackoff(3, limit)).toBe(20 * 60_000);
  });

  it('退避封顶 30 分钟', () => {
    expect(computeRetryBackoff(5, new Error('code=11247'))).toBe(MAX_RETRY_BACKOFF_MS);
    expect(computeRetryBackoff(10, new Error('Network Error'))).toBe(MAX_RETRY_BACKOFF_MS);
  });
});
