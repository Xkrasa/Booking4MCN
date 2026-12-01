/**
 * outbox 投递失败的退避计算。
 *
 * 飞书对同一接收人的消息限频是 5 QPS，超限返回 11247 / 99991400。这类失败与网络
 * 抖动不同：60 秒级的常规退避不足以避开限流窗口，且重试批次仍会在同一秒内连发，
 * 5 次机会几分钟内耗尽后直接进死信。限流失败因此抬到 5 分钟最小退避。
 */

const RATE_LIMIT_PATTERN =
  /(11247|11232|99991400|230020|frequency limit|rate limit|too many request)/i;

export const MIN_RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
export const MAX_RETRY_BACKOFF_MS = 30 * 60_000;

export function isRateLimitFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return RATE_LIMIT_PATTERN.test(message);
}

/**
 * 第 nextAttempts 次失败后的退避：常规 2^attempts*30s；限流走独立序列
 * 5/10/20/30 分钟，避免 5 次机会在几分钟内耗尽。两者均封顶 30 分钟。
 */
export function computeRetryBackoff(nextAttempts: number, error: unknown): number {
  const base = isRateLimitFailure(error)
    ? MIN_RATE_LIMIT_BACKOFF_MS * 2 ** Math.max(nextAttempts - 1, 0)
    : 2 ** nextAttempts * 30_000;
  return Math.min(base, MAX_RETRY_BACKOFF_MS);
}
