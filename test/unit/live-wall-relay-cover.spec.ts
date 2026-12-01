import {
  DEFAULT_RELAY_BASE,
  describeRelayProbeFailure,
  relayCoverBucket,
  relayCoverUrl,
  relayHlsUrl,
  relayPaths,
  resolveRelayBase,
} from '@shared/live-wall-relay';

/**
 * 本机中继的地址与封面 URL。
 *
 * 证伪点：
 *  - 地址**可配置但只允许回环**：换机器/换端口必须能不改代码就切过去，
 *    而局域网 IP / 域名一律回落默认值（ADR-0020：跨机看不到画面是设计结果）；
 *  - 刷新桶按 120s 归一，同一桶内同一 sphId 必须得到同一个 URL——否则每次渲染都会重下图；
 *  - sphId 要 URL 编码（数仓里出现过带空格/特殊字符的 platform_code）。
 */
describe('本机中继 · 地址与封面', () => {
  it('默认指向 127.0.0.1（而不是局域网 IP 或外网域名）', () => {
    expect(DEFAULT_RELAY_BASE).toBe('http://127.0.0.1:8686');
    expect(resolveRelayBase()).toBe(DEFAULT_RELAY_BASE);
  });

  it('允许换端口：换机器/换端口必须能不改代码就切过去', () => {
    expect(resolveRelayBase('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
  });

  it('末尾斜杠被归一化（否则拼出来的 URL 会变双斜杠）', () => {
    expect(resolveRelayBase('http://127.0.0.1:9000/')).toBe('http://127.0.0.1:9000');
  });

  it('非回环地址或带路径/查询/userinfo 一律回落默认值', () => {
    const rejected = [
      'http://192.168.1.10:8686',
      'http://example.com:8686',
      'https://127.0.0.1:8686',
      'http://127.0.0.1:8686/path',
      'http://user@127.0.0.1:8686',
      'http://127.0.0.1:8686?x=1',
      'http://127.0.0.1:8686#frag',
      'not-a-url',
      '',
      '   ',
      null,
      undefined,
    ];
    for (const raw of rejected) {
      expect(resolveRelayBase(raw)).toBe(DEFAULT_RELAY_BASE);
    }
  });

  it('同一刷新桶内 URL 稳定，跨桶才变化', () => {
    // 以桶起点为锚，避免「起点恰好靠近桶尾」让断言随机失败
    const bucketStart = Math.floor(1_700_000_000_000 / 120_000) * 120_000;
    expect(relayCoverBucket(bucketStart)).toBe(relayCoverBucket(bucketStart + 119_999));
    expect(
      relayCoverUrl(DEFAULT_RELAY_BASE, 'sph-1', relayCoverBucket(bucketStart)),
    ).toBe(
      relayCoverUrl(
        DEFAULT_RELAY_BASE,
        'sph-1',
        relayCoverBucket(bucketStart + 119_999),
      ),
    );
    expect(relayCoverBucket(bucketStart)).not.toBe(relayCoverBucket(bucketStart + 120_000));
  });

  it('拼出中继的封面路径，并对 sphId 做 URL 编码', () => {
    expect(relayCoverUrl(DEFAULT_RELAY_BASE, 'sph_demo_005', 7)).toBe(
      'http://127.0.0.1:8686/cover/sph_demo_005.jpg?b=7',
    );
    expect(relayCoverUrl(DEFAULT_RELAY_BASE, 'sph a/b', 0)).toBe(
      'http://127.0.0.1:8686/cover/sph%20a%2Fb.jpg?b=0',
    );
  });

  it('HLS 地址指向中继的 index.m3u8（播放器唯一入口）', () => {
    expect(relayHlsUrl(DEFAULT_RELAY_BASE, 'sph-1')).toBe(
      'http://127.0.0.1:8686/live/sph-1/index.m3u8',
    );
  });

  it('换端口后 URL 跟着变（地址不是写死的证明）', () => {
    const custom = resolveRelayBase('http://127.0.0.1:9000');
    expect(relayHlsUrl(custom, 'sph-1')).toBe(
      'http://127.0.0.1:9000/live/sph-1/index.m3u8',
    );
  });

  it('路径与本机中继的路由一致（cover / live 两条）', () => {
    expect(relayPaths('sph-1')).toEqual({
      cover: '/cover/sph-1.jpg',
      hls: '/live/sph-1/index.m3u8',
    });
  });
});

describe('探测失败分档（不再断言没验证过的事实）', () => {
  it('超时 → 指向「中继在忙/卡住」，不是「没运行」', () => {
    const copy = describeRelayProbeFailure('timeout');
    expect(copy.headline).toContain('超时');
    expect(copy.hint).toContain('重启');
  });

  it('HTTP 错误 → 指向「中继在跑但自身报错」', () => {
    const copy = describeRelayProbeFailure('http');
    expect(copy.headline).toContain('错误状态');
    expect(copy.hint).toContain('控制台');
  });

  it('网络层失败 → 明说两种可能，并给出用封面判断的可靠信号', () => {
    const copy = describeRelayProbeFailure('network');
    expect(copy.hint).toContain('127.0.0.1');
    expect(copy.hint).toContain('封面');
    // 关键：不能把「没运行」当成结论
    expect(copy.headline).not.toContain('未运行');
  });

  it('未知（null）走网络层文案，不抛错', () => {
    expect(describeRelayProbeFailure(null)).toEqual(describeRelayProbeFailure('network'));
  });
});
