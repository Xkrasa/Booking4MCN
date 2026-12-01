import {
  FeishuSendThrottle,
  MIN_SEND_INTERVAL_MS,
} from '@server/modules/notification/feishu-send-throttle';

/**
 * 按接收人的发送节流：同一人相邻两条消息至少间隔 300ms（≈3.3 条/秒），
 * 低于飞书同用户 5 QPS 的限制；不同接收人之间互不牵连。
 */
describe('FeishuSendThrottle', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T02:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('同一接收人第二条消息要等满最小间隔', async () => {
    const throttle = new FeishuSendThrottle();
    await throttle.waitTurn(['u-1']);

    const startedAt = Date.now();
    let resolvedAt = 0;
    const pending = throttle.waitTurn(['u-1']).then(() => {
      resolvedAt = Date.now();
    });

    await jest.advanceTimersByTimeAsync(MIN_SEND_INTERVAL_MS - 1);
    expect(resolvedAt).toBe(0);

    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(resolvedAt - startedAt).toBe(MIN_SEND_INTERVAL_MS);
  });

  it('不同接收人互不影响', async () => {
    const throttle = new FeishuSendThrottle();
    await throttle.waitTurn(['u-1']);
    await expect(throttle.waitTurn(['u-2'])).resolves.toBeUndefined();
  });

  it('多接收人按最晚可用时刻等待，发送后各自都被记录', async () => {
    const throttle = new FeishuSendThrottle();
    await throttle.waitTurn(['u-1']);
    await jest.advanceTimersByTimeAsync(100);

    let done = false;
    const pending = throttle.waitTurn(['u-1', 'u-2']).then(() => {
      done = true;
    });

    await jest.advanceTimersByTimeAsync(MIN_SEND_INTERVAL_MS - 100 - 1);
    expect(done).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
  });
});
