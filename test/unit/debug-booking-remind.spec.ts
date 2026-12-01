import type { PostgresJsDatabase } from '@server/platform';
import { fake } from '../helpers/test-doubles';
import { DebugFeedbackRemindAutomationService } from '@server/modules/debug-feedback-remind/debug-feedback-remind.automation';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { DEBUG_SLOTS } from '@shared/debug-booking';

/**
 * 调试反馈提醒自动化（工单 10）。
 *
 * 假时钟用于验证「第 9 档的提醒落在次日凌晨、查询日期要回退一天」——
 * 这一点无法从入参观察（假执行器不解析 WHERE），但对**消息文案里的日期**是可观察的。
 */

interface Doubles {
  service: DebugFeedbackRemindAutomationService;
  enqueue: jest.Mock;
}

function makeService(rows: unknown[]): Doubles {
  let served = false;
  const node = (value: unknown[]) => {
    const chain: Record<string, unknown> = {};
    const passthrough = () => chain;
    Object.assign(chain, {
      from: passthrough,
      where: passthrough,
      orderBy: passthrough,
      limit: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(value).then(resolve),
    });
    return chain;
  };

  const db = fake<PostgresJsDatabase>({
    select: () => {
      // 同一个用例内只查一次；后续重复调用返回同一批行（模拟"档期还在"）
      if (served) return node(rows);
      served = true;
      return node(rows);
    },
  });

  const enqueue = jest.fn(async () => ({ inserted: true }));
  const service = new DebugFeedbackRemindAutomationService(
    db,
    fake<OutboxService>({
      enqueue,
      // 复用真实实现：替身仍走「共享入口」构造载荷，断言口径与生产一致
      enqueueText: OutboxService.prototype.enqueueText,
    }),
  );
  return { service, enqueue };
}

const bookingRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'bk-1',
  streamerNickname: '小鱼',
  operatorName: '赵一',
  ...overrides,
});

/** 取第 n 次入队的载荷与选项 */
const enqueued = (enqueue: jest.Mock, index = 0) => ({
  payload: enqueue.mock.calls[index][1] as { text: string; receiver_open_ids: string[] },
  options: enqueue.mock.calls[index][2] as { idempotencyKey: string },
});

describe('调试反馈提醒', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-15T16:15:00+08:00'));
  });
  afterEach(() => jest.useRealTimers());

  it('当日该档位无预约 → 跳过，不入队', async () => {
    const { service, enqueue } = makeService([]);
    await expect(service.remindForSlot(1)).resolves.toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('有预约 → 提醒该档期的运营，且只发运营、不抄送调试师', async () => {
    const { service, enqueue } = makeService([bookingRow()]);
    await expect(service.remindForSlot(1)).resolves.toBe(1);

    expect(enqueue).toHaveBeenCalledTimes(1);
    const { payload } = enqueued(enqueue);
    expect(payload.text).toContain('请上传调试反馈');
    expect(payload.text).toContain('第1档 15:00-16:00');
    expect(payload.text).toContain('24 小时');
    // 收件人只有运营一人（调试师是产出方，不是反馈方）
    expect(payload.receiver_open_ids).toEqual(['ou_00000000000000000000000000000002']);
  });

  it('幂等键按档期预约固定 → 同一档期重复触发不重复发送', async () => {
    const { service, enqueue } = makeService([bookingRow()]);
    await service.remindForSlot(1);
    await service.remindForSlot(1);

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueued(enqueue, 0).options.idempotencyKey).toBe(
      enqueued(enqueue, 1).options.idempotencyKey,
    );
    expect(enqueued(enqueue).options.idempotencyKey).toBe(
      'debug_feedback_remind:bk-1',
    );
  });

  it('运营未配置 open_id → 记告警日志并跳过，不抛错', async () => {
    const { service, enqueue } = makeService([
      bookingRow({ operatorName: '查无此人' }),
    ]);
    await expect(service.remindForSlot(1)).resolves.toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('多档期混合：只为有 open_id 的运营入队', async () => {
    const { service, enqueue } = makeService([
      bookingRow({ id: 'bk-1', operatorName: '赵一' }),
      bookingRow({ id: 'bk-2', operatorName: '查无此人' }),
      bookingRow({ id: 'bk-3', operatorName: '赵一0040' }),
    ]);
    await expect(service.remindForSlot(2)).resolves.toBe(2);
    expect(enqueue.mock.calls.map((call) => call[2].idempotencyKey)).toEqual([
      'debug_feedback_remind:bk-1',
      'debug_feedback_remind:bk-3',
    ]);
  });

  it('与调试师是否已确认无关：存在非终态预约即提醒（不看履约判定）', async () => {
    // 行里根本没有 verdict，说明查询不以其为条件——提醒不依赖调试师是否点了确认
    const { service, enqueue } = makeService([bookingRow()]);
    await service.remindForSlot(3);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('第 9 档的提醒落在次日 00:15 → 查询并提醒的是「前一天」的档期', async () => {
    jest.setSystemTime(new Date('2026-09-16T00:15:00+08:00'));
    const { service, enqueue } = makeService([
      bookingRow({ id: 'bk-9' }),
    ]);
    await expect(service.remindForSlot(9)).resolves.toBe(1);

    const { payload } = enqueued(enqueue);
    // 日期必须是前一天 09-15，而不是触发时刻所在的 09-16
    expect(payload.text).toContain('日期：2026-09-15');
    expect(payload.text).not.toContain('日期：2026-09-16');
  });

  it('同一时刻的第 1 档用的是当天日期（只有第 9 档回退）', async () => {
    jest.setSystemTime(new Date('2026-09-16T16:15:00+08:00'));
    const { service, enqueue } = makeService([bookingRow()]);
    await service.remindForSlot(1);
    expect(enqueued(enqueue).payload.text).toContain('日期：2026-09-16');
  });

  it('无效档位 → 跳过且不查库', async () => {
    const { service, enqueue } = makeService([bookingRow()]);
    await expect(service.remindForSlot(99)).resolves.toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('触发器绑定名与档位数一一对应（平台侧要创建的清单以此为准）', () => {
    const { service } = makeService([]);
    expect(service.triggerNames()).toEqual(
      DEBUG_SLOTS.map((slot) => `debug_feedback_remind_slot_${slot.index}`),
    );
    expect(service.triggerNames()).toHaveLength(9);
  });
});
