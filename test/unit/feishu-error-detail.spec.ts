import { describeFeishuFailure, summarizeFeishuFailures } from '@server/modules/feishu-sheet/feishu-error-detail';

/**
 * 飞书失败文案要带上响应体里的 code/msg。
 *
 * 原实现只记 `error.message`，4xx 时永远是「Request failed with status code 400」，
 * 无法区分收件人 ID 失效（230001 / 99992361）与应用权限问题。2026-11-07 妆造提醒
 * 的四档失败正是这样查不出原因。
 */
describe('describeFeishuFailure', () => {
  it('响应体里的错误码可用，但请求 message 也不透传', () => {
    const text = describeFeishuFailure({
      message: 'Request failed with status code 400',
      response: {
        status: 400,
        data: { code: 230001, msg: 'invalid receive_id', log_id: 'abc' },
      },
    });
    expect(text).toContain('400');
    expect(text).toContain('230001');
    expect(text).not.toContain('invalid receive_id');
    expect(text).not.toContain('Request failed');
  });

  it('字符串响应体不透传', () => {
    const text = describeFeishuFailure({
      message: 'Request failed with status code 403',
      response: { status: 403, data: 'Forbidden' },
    });
    expect(text).toContain('403');
    expect(text).not.toContain('Forbidden');
    expect(text).not.toContain('Request failed');
  });

  it('无响应体时退回原始 message（网络错误场景）', () => {
    expect(describeFeishuFailure(new Error('Network Error'))).toBe('Network Error');
  });

  it('响应体过长时截断，避免刷屏', () => {
    const text = describeFeishuFailure({
      message: 'boom',
      response: { status: 500, data: { msg: 'x'.repeat(1000) } },
    });
    expect(text.length).toBeLessThan(400);
  });

  it('失败数组汇总不信任上游原文，只保留错误码和 HTTP 状态', () => {
    const text = summarizeFeishuFailures([
      {
        error:
          'ou_sensitive123 user@example.test Request failed with status code 400 [400] {"code":230013,"msg":"private response"}',
      },
      { error: 'ou_sensitive456 secret payload' },
      { error: '飞书请求失败 [HTTP 503]' },
    ]);

    expect(text).toContain('code=230013');
    expect(text).toContain('HTTP 503');
    expect(text).toContain('未知错误');
    expect(text).not.toMatch(/ou_sensitive|user@example|private response|secret payload/);
  });
});
