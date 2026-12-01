import { FeishuOutboxDispatcher } from '@server/modules/notification/feishu-outbox.dispatcher';
import { MIN_SEND_INTERVAL_MS } from '@server/modules/notification/feishu-send-throttle';
import type { NotificationOutbox } from '@server/modules/notification/outbox.types';

/**
 * 接线测试：节流器必须真的挂在两条投递通道的发送之前。
 * 只测节流器本身不足以证明它被 dispatcher 使用——接线被删时单测仍会全绿。
 */
function makeMessage(
  id: string,
  payload: unknown,
  topic = 'feishu.appointment_status',
): NotificationOutbox {
  return {
    id,
    topic,
    payload,
    status: 'pending',
    attempts: 0,
    maxAttempts: 5,
    nextAttemptAt: Date.now(),
    idempotencyKey: `k-${id}`,
    createdAt: Date.now(),
  };
}

function makeDispatcher(overrides: {
  sendNotification?: jest.Mock;
  sendTextMessagesToUsers?: jest.Mock;
}) {
  const sendNotification = overrides.sendNotification ?? jest.fn().mockResolvedValue(true);
  const sendTextMessagesToUsers =
    overrides.sendTextMessagesToUsers ?? jest.fn().mockResolvedValue([]);
  const dispatcher = new FeishuOutboxDispatcher(
    { setDispatcher: jest.fn() } as never,
    { sendNotification } as never,
    { sendTextMessagesToUsers } as never,
    { enqueueText: jest.fn() } as never,
  );
  return { dispatcher, sendNotification, sendTextMessagesToUsers };
}

/** dispatch 是私有方法；这里从真实入口驱动，避免绕过接线 */
function dispatch(dispatcher: FeishuOutboxDispatcher, message: NotificationOutbox) {
  return (dispatcher as unknown as { dispatch(m: NotificationOutbox): Promise<void> }).dispatch(
    message,
  );
}

describe('FeishuOutboxDispatcher 发送节流', () => {
  const appointmentPayload = (id: string, receiver: string) => ({
    appointment_id: id,
    old_status: '待预约',
    new_status: '已确认',
    receiver_users: [receiver],
  });

  it('插件通道：同一接收人连续两条消息间隔不小于最小间隔', async () => {
    const { dispatcher, sendNotification } = makeDispatcher({});
    const receiver = '1000000000000021';

    const startedAt = Date.now();
    await dispatch(dispatcher, makeMessage('a', appointmentPayload('a', receiver)));
    await dispatch(dispatcher, makeMessage('b', appointmentPayload('b', receiver)));

    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(MIN_SEND_INTERVAL_MS - 10);
  });

  it('OpenAPI 通道：同一 open_id 连续两条文本间隔不小于最小间隔', async () => {
    const { dispatcher, sendTextMessagesToUsers } = makeDispatcher({});
    const openId = 'ou_throttle_test';

    const sentAt: number[] = [];
    sendTextMessagesToUsers.mockImplementation(async () => {
      sentAt.push(Date.now());
      return [];
    });

    await dispatch(
      dispatcher,
      makeMessage('c', { receiver_open_ids: [openId], text: '第一条' }, 'feishu.openapi_text'),
    );
    await dispatch(
      dispatcher,
      makeMessage('d', { receiver_open_ids: [openId], text: '第二条' }, 'feishu.openapi_text'),
    );

    expect(sentAt).toHaveLength(2);
    expect((sentAt[1] ?? 0) - (sentAt[0] ?? 0)).toBeGreaterThanOrEqual(MIN_SEND_INTERVAL_MS - 10);
  });
});
