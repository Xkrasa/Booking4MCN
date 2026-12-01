import { isPermanentFeishuDeliveryError } from '@server/modules/notification/feishu-outbox.dispatcher';
import { PermanentDeliveryError } from '@server/modules/notification/outbox.types';

/**
 * 永久投递错误识别：区分「数据配置错、重试不会好」与「临时故障、应继续退避重试」。
 * 判定被删或放宽时，本测试失败——防止静默退回无意义重试。
 */
describe('isPermanentFeishuDeliveryError', () => {
  it('飞书 99992361（open_id 跨应用）判为永久错误', () => {
    const text =
      '飞书 Open API 文本发送失败 (msg-1): [{"openId":"ou_xxx","error":"code":99992361}]';
    expect(isPermanentFeishuDeliveryError(text)).toBe(true);
  });

  it('错误明细含 open_id cross app 判为永久错误', () => {
    const text =
      '飞书 Open API 文本发送失败 (msg-2): [{"openId":"ou_yyy","error":"open_id cross app"}]';
    expect(isPermanentFeishuDeliveryError(text)).toBe(true);
  });

  it('普通超时 / 500 文本判为非永久错误', () => {
    expect(isPermanentFeishuDeliveryError('飞书 Open API 超时 (msg-3): ETIMEDOUT')).toBe(false);
    expect(isPermanentFeishuDeliveryError('飞书 Open API 文本发送失败 (msg-4): 500')).toBe(false);
  });

  it('空字符串判为非永久错误', () => {
    expect(isPermanentFeishuDeliveryError('')).toBe(false);
  });
});

describe('PermanentDeliveryError', () => {
  it('是 Error 子类且 name 可辨识', () => {
    const err = new PermanentDeliveryError('致命错误');
    expect(err.name).toBe('PermanentDeliveryError');
    expect(err instanceof Error).toBe(true);
    expect(err.message).toBe('致命错误');
  });
});
