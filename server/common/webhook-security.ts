import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Agent, type Dispatcher } from 'undici';

const PRIVATE_RANGES = new BlockList();
PRIVATE_RANGES.addSubnet('0.0.0.0', 8, 'ipv4');
PRIVATE_RANGES.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_RANGES.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE_RANGES.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_RANGES.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_RANGES.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_RANGES.addSubnet('192.0.0.0', 24, 'ipv4');
PRIVATE_RANGES.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_RANGES.addSubnet('198.18.0.0', 15, 'ipv4');
PRIVATE_RANGES.addSubnet('224.0.0.0', 4, 'ipv4');
PRIVATE_RANGES.addAddress('::', 'ipv6');
PRIVATE_RANGES.addAddress('::1', 'ipv6');
PRIVATE_RANGES.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_RANGES.addSubnet('fe80::', 10, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().split('%')[0];
  const family = isIP(ip);
  if (family === 4) return PRIVATE_RANGES.check(ip, 'ipv4');
  if (family === 6) {
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
    if (mapped) return PRIVATE_RANGES.check(mapped, 'ipv4');
    return PRIVATE_RANGES.check(ip, 'ipv6');
  }
  return true;
}

export async function validateWebhookUrl(raw: string, env: NodeJS.ProcessEnv = process.env): Promise<URL> {
  const url = new URL(raw);
  const allowedHosts = (env.WEBHOOK_ALLOWED_HOSTS ?? '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (url.protocol !== 'https:' || url.username || url.password || !allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new Error('Webhook 仅允许 HTTPS 且目标主机必须加入 WEBHOOK_ALLOWED_HOSTS');
  }
  const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('Webhook 目标不得解析到内网、回环或链路本地地址');
  }
  return url;
}

export async function postWebhook(
  raw: string,
  body: unknown,
  dependencies: { fetch?: typeof fetch; createDispatcher?: () => Dispatcher } = {},
): Promise<void> {
  const url = await validateWebhookUrl(raw);
  const request = dependencies.fetch ?? fetch;
  let dispatcher: Dispatcher | undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    // 生产 dispatcher 在每次实际连接前再次校验地址，关闭 DNS 重绑定窗口。
    dispatcher = dependencies.createDispatcher?.() ?? new Agent({
      connectTimeout: 3_000,
      headersTimeout: 5_000,
      bodyTimeout: 5_000,
      maxResponseSize: 64 * 1024,
      connect: {
        lookup(hostname, options, callback) {
          void lookup(hostname, { ...options, all: true, verbatim: true }).then((addresses) => {
            if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
              callback(new Error('Webhook 连接目标为受保护地址'), '');
              return;
            }
            const selected = addresses[0];
            callback(null, selected.address, selected.family);
          }).catch((error: Error) => callback(error, ''));
        },
      },
    });
    const response = await request(url, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      dispatcher,
    } as RequestInit & { dispatcher: unknown });
    if (!response.ok) throw new Error(`Webhook 通知发送失败 (${response.status})`);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > 64 * 1024) throw new Error('Webhook 响应过大');
    if (response.body) {
      const reader = response.body.getReader();
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > 64 * 1024) {
          await reader.cancel();
          throw new Error('Webhook 响应过大');
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && /fetch failed|redirect|abort/i.test(error.message)) {
      throw new Error('Webhook 请求失败、超时或重定向被拒绝');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (dispatcher) await dispatcher.close().catch(() => undefined);
  }
}
