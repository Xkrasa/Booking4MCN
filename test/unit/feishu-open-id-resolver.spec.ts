import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';

/**
 * 调试通知收件人 open_id 解析：
 * 读取名册配置的 `openId`（trim 后返回），未配置时返回 `null` 由调用方回退管理员兜底。
 */
describe('FeishuOpenIdResolver', () => {
  it('名册配置了 open_id → trim 后返回且来源为 roster', async () => {
    const resolver = new FeishuOpenIdResolver();

    const result = await resolver.resolveStaffOpenId({
      name: '调试师甲',
      userId: '7123456789',
      openId: '  ou_target_123  ',
    });

    expect(result).toEqual({ openId: 'ou_target_123', source: 'roster' });
  });

  it('名册未配置或为空白 → 返回 null 且来源为 fallback', async () => {
    const resolver = new FeishuOpenIdResolver();

    await expect(
      resolver.resolveStaffOpenId({
        name: '调试师甲',
        userId: '7123456789',
        openId: null,
      }),
    ).resolves.toEqual({ openId: null, source: 'fallback' });

    await expect(
      resolver.resolveStaffOpenId({
        name: '调试师甲',
        userId: '7123456789',
        openId: '   ',
      }),
    ).resolves.toEqual({ openId: null, source: 'fallback' });
  });
});
