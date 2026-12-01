import { extractApiErrorMessage } from '@/lib/api-error';

/**
 * 错误文案提取的取值顺序测试（本仓唯一实现，见 `client/src/lib/api-error.ts`）。
 *
 * 只测外部行为：给一个错误对象 → 返回哪一档文案。不测实现细节。
 *
 * 四档顺序：`response.data.error.message` → `response.data.message`
 *          → `error.message` → 调用方兜底。
 *
 * 第三档是本文件存在的主要理由：收敛前仓库里有四个副本，其中三个**没有**这一档，
 * 于是「请求根本没发出去」这类错误（只有 `Error.message`）只能显示通用兜底 ——
 * 排障信息净损失。收敛到唯一实现时把它补上了，这里锁定它不被改回去。
 */
describe('extractApiErrorMessage — 取值顺序', () => {
  it('第 1 档：响应体嵌套 error.message 优先于外层 message', () => {
    expect(
      extractApiErrorMessage(
        {
          response: { data: { error: { message: '嵌套的服务端原因' }, message: '外层原因' } },
          message: '本地原因',
        },
        '兜底',
      ),
    ).toBe('嵌套的服务端原因');
  });

  it('第 2 档：响应体 message', () => {
    expect(
      extractApiErrorMessage(
        { response: { data: { message: '服务端文案' } }, message: '本地原因' },
        '兜底',
      ),
    ).toBe('服务端文案');
  });

  it('第 3 档：没有响应体时取 error.message（收敛前三个副本会在此回归为兜底）', () => {
    expect(extractApiErrorMessage(new Error('Network Error'), '兜底')).toBe('Network Error');
    expect(extractApiErrorMessage({ message: '本地原因' }, '兜底')).toBe('本地原因');
  });

  it('第 4 档：四档都取不到时用调用方兜底', () => {
    expect(extractApiErrorMessage({}, '兜底')).toBe('兜底');
    expect(extractApiErrorMessage({ response: { data: {} } }, '兜底')).toBe('兜底');
    expect(extractApiErrorMessage({ response: { data: { error: {} } } }, '兜底')).toBe('兜底');
  });

  it('入参为 null / undefined / 非对象时不抛错，回落兜底', () => {
    expect(extractApiErrorMessage(null, '兜底')).toBe('兜底');
    expect(extractApiErrorMessage(undefined, '兜底')).toBe('兜底');
    expect(extractApiErrorMessage('boom', '兜底')).toBe('兜底');
    expect(extractApiErrorMessage(500, '兜底')).toBe('兜底');
  });

  it('空串文案被采纳（`??` 只对 null/undefined 回落）——既有语义，四个副本一致，本改动未改它', () => {
    expect(extractApiErrorMessage({ response: { data: { message: '' } } }, '兜底')).toBe('');
  });
});
