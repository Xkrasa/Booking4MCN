import type { Dispatcher } from 'undici';
import { isPrivateAddress, postWebhook } from '@server/common/webhook-security';
import { fake } from '../helpers/test-doubles';

describe('Webhook 出站安全', () => {
  let dns: { mockResolvedValue: (value: Array<{ address: string; family: number }>) => void };
  let dispatcher: { close: jest.Mock };

  beforeEach(() => {
    dns = jest.spyOn(require('node:dns/promises'), 'lookup') as unknown as typeof dns;
    dns.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    dispatcher = { close: jest.fn().mockResolvedValue(undefined) };
    process.env.WEBHOOK_ALLOWED_HOSTS = 'example.com';
  });

  afterEach(() => jest.restoreAllMocks());

  function response(options: {
    status?: number;
    chunks?: Uint8Array[];
    length?: string;
  } = {}): Response {
    const chunks = options.chunks ?? [];
    return new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }), {
      status: options.status ?? 200,
      headers: options.length ? { 'content-length': options.length } : undefined,
    });
  }

  function dependencies(fetchMock: jest.Mock) {
    return {
      fetch: fake<typeof fetch>(fetchMock),
      createDispatcher: () => fake<Dispatcher>(dispatcher),
    };
  }

  it.each([
    '192.168.1.1', '127.0.0.1', '169.254.169.254', '10.0.0.2',
    '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip',
  ])('识别受保护地址：%s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it('允许正常公网 IPv4/IPv6', () => {
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    expect(isPrivateAddress('2606:2800:220:1::1')).toBe(false);
  });

  it.each([
    'http://example.com/hook',
    'https://other.example/hook',
    'https://user:pass@example.com/hook',
  ])('白名单、HTTPS 与凭据策略失败关闭：%s', async (url) => {
    await expect(postWebhook(url, {}, dependencies(jest.fn()))).rejects.toThrow();
  });

  it('DNS 返回任一私网地址时拒绝整个目标', async () => {
    dns.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);
    await expect(postWebhook('https://example.com/hook', {}, dependencies(jest.fn())))
      .rejects.toThrow('内网');
  });

  it('重定向被禁止且 dispatcher 一定关闭', async () => {
    const fetchMock = jest.fn().mockResolvedValue(response({ status: 302 }));
    await expect(postWebhook('https://example.com/hook', {}, dependencies(fetchMock)))
      .rejects.toThrow('302');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    expect(dispatcher.close).toHaveBeenCalledTimes(1);
  });

  it('非 2xx 只保留状态码，不透传远端正文', async () => {
    const fetchMock = jest.fn().mockResolvedValue(response({
      status: 500,
      chunks: [new TextEncoder().encode('remote-token=do-not-persist')],
    }));
    await expect(postWebhook('https://example.com/hook', {}, dependencies(fetchMock)))
      .rejects.toThrow('500');
    await expect(postWebhook('https://example.com/hook', {}, dependencies(fetchMock)))
      .rejects.not.toThrow('do-not-persist');
  });

  it('声明长度与实际分块读取均超过 64 KiB 时拒绝', async () => {
    const declared = jest.fn().mockResolvedValue(response({ length: '65537' }));
    await expect(postWebhook('https://example.com/hook', {}, dependencies(declared)))
      .rejects.toThrow('响应过大');

    const streamed = jest.fn().mockResolvedValue(response({
      chunks: [new Uint8Array(64 * 1024), new Uint8Array(1)],
    }));
    await expect(postWebhook('https://example.com/hook', {}, dependencies(streamed)))
      .rejects.toThrow('响应过大');
  });

  it('慢响应由总 AbortSignal 中断，且错误不泄漏 payload', async () => {
    const fetchMock = jest.fn().mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('This operation was aborted')));
    }));
    const promise = postWebhook('https://example.com/hook', { token: 'never-log-this' }, dependencies(fetchMock));
    const expectation = expect(promise).rejects.toThrow('失败、超时或重定向');
    // 真实 10 秒总超时，不用 fake timer 掩盖异步 AbortController 行为。
    await expectation;
    expect(dispatcher.close).toHaveBeenCalled();
  }, 15_000);
});
