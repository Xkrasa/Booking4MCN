import {
  ExternalStreamerService,
  normalizeSphId,
} from '@server/modules/external-streamer/external-streamer.service';

type MetricValue = { revenue: number; duration: number };
type Internals = {
  getPool: () => unknown;
  queryWithRetry: (
    sql: string,
    params?: unknown[],
    opts?: { retries?: number; timeoutMs?: number },
  ) => Promise<unknown[]>;
  scheduleMetricCache: Map<string, { value: MetricValue; expireAt: number }>;
};

describe('ExternalStreamerService — 历史日期指标缓存（scheduleMetricCache）', () => {
  const PAST_DATE = '2026-01-10';
  let service: ExternalStreamerService;
  let internals: Internals;
  let querySpy: jest.SpyInstance;

  beforeEach(() => {
    service = new ExternalStreamerService();
    internals = service as unknown as Internals;
    internals.scheduleMetricCache.clear();
    jest.spyOn(internals, 'getPool').mockReturnValue({});
    querySpy = jest
      .spyOn(internals, 'queryWithRetry')
      .mockResolvedValue([
        { sph_id: 'sph-1', live_date: `${PAST_DATE} 00:00:00`, revenue: 100, duration_hour: 2 },
      ]);
  });

  it('历史日期指标缓存 60 分钟：连续两轮轮询只查一次数仓', async () => {
    const first = await service.getRevenueDurationRangeMap(['sph-1'], [PAST_DATE]);
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(first.degraded).toBe(false);
    expect(first.map.get('sph-1|2026-01-10')).toEqual({ revenue: 100, duration: 2 });

    const second = await service.getRevenueDurationRangeMap(['sph-1'], [PAST_DATE]);
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(second.map.get('sph-1|2026-01-10')).toEqual({ revenue: 100, duration: 2 });
  });

  it('缓存过期后重新查数仓并回填', async () => {
    await service.getRevenueDurationRangeMap(['sph-1'], [PAST_DATE]);
    const entry = internals.scheduleMetricCache.get('sph-1|2026-01-10');
    expect(entry).toBeDefined();
    if (!entry) return;
    entry.expireAt = Date.now() - 1;

    const third = await service.getRevenueDurationRangeMap(['sph-1'], [PAST_DATE]);
    expect(querySpy).toHaveBeenCalledTimes(2);
    expect(third.map.get('sph-1|2026-01-10')).toEqual({ revenue: 100, duration: 2 });
  });

  it('数仓查询失败时 degraded=true 且仍返回已聚合部分', async () => {
    querySpy.mockRejectedValueOnce(new Error('数仓连接失败'));
    const failed = await service.getRevenueDurationRangeMap(['sph-1'], [PAST_DATE]);
    expect(failed.degraded).toBe(true);
    expect(failed.map.size).toBe(0);
  });
});

describe('normalizeSphId — 数仓 platform_code 归一化', () => {
  it('去除前后空白', () => {
    expect(normalizeSphId('  sph_demo_003 ')).toBe('sph_demo_003');
    expect(normalizeSphId('\tsph-1\n')).toBe('sph-1');
  });

  it('空值返回空串', () => {
    expect(normalizeSphId(null)).toBe('');
    expect(normalizeSphId(undefined)).toBe('');
    expect(normalizeSphId('   ')).toBe('');
  });
});
