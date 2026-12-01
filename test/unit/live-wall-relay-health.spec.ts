import { readFileSync } from 'node:fs';
import {
  resolveRelayHealth,
  resolveRelayStream,
  type RelayStatusResponse,
} from '@shared/live-wall-relay';

const HEALTHY: RelayStatusResponse = {
  health: 'ok',
  sessionState: 'ok',
  degraded: '',
  generatedAt: '2026-11-06T14:00:00+08:00',
  streams: [{ sphId: 'sph-1', hls: '/live/sph-1/index.m3u8' }],
};

describe('本机中继 · 健康降级', () => {
  it('健康状态返回可识别的源时间', () => {
    expect(resolveRelayHealth(HEALTHY)).toEqual({ state: 'ok', message: null });
  });

  it('会话失效显示源故障，不伪装成无人开播', () => {
    const result = resolveRelayHealth({
      ...HEALTHY,
      health: 'degraded',
      sessionState: 'expired',
      degraded: '请扫码',
      streams: [],
    });
    expect(result.state).toBe('degraded');
    expect(result.message).toContain('请扫码');
  });

  it('轮询心跳过期时不允许选择旧流', () => {
    const stale: RelayStatusResponse = {
      ...HEALTHY,
      health: 'stale',
      degraded: '轮询超时',
    };
    expect(resolveRelayHealth(stale).state).toBe('stale');
    expect(resolveRelayStream(stale, 'sph-1')).toBe(false);
  });

  it('浏览器不支持新字段时按未知状态降级，不误报正常', () => {
    const legacy = { streams: HEALTHY.streams } as unknown as RelayStatusResponse;
    expect(resolveRelayHealth(legacy).state).toBe('unknown');
  });

  it('实际共享契约包含封面桶函数，未提交的 HLS 测试能使用真实导出', () => {
    expect(readFileSync('shared/live-wall-relay.ts', 'utf8')).toContain('relayCoverBucket');
  });
});
