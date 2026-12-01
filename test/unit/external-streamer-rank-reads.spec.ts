import { Logger } from '@nestjs/common';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';

type Internals = {
  getPool: () => unknown;
  queryWithRetry: (
    sql: string,
    params?: unknown[],
    opts?: { retries?: number; timeoutMs?: number },
  ) => Promise<unknown[]>;
};

describe('ExternalStreamerService — 排行与读路径纯函数化回归', () => {
  let service: ExternalStreamerService;
  let internals: Internals;
  let querySpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    service = new ExternalStreamerService();
    internals = service as unknown as Internals;
    jest.spyOn(internals, 'getPool').mockReturnValue({});
    querySpy = jest.spyOn(internals, 'queryWithRetry').mockResolvedValue([]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('getStreamerRangeRanking 解析数仓行（不再抛 reading queryRangeRanking）', async () => {
    querySpy.mockResolvedValue([
      {
        sph_id: 'sph001',
        nick_name: '林渔渔',
        total_reward: 1200,
        total_duration: 8.5,
      },
      { sph_id: 'sph002', nick_name: null, total_reward: 300, total_duration: 4 },
    ]);

    const result = await service.getStreamerRangeRanking({
      startDate: '2026-11-01',
      endDate: '2026-11-11',
      metric: 'revenue',
      limit: 50,
    });

    expect(result.failed).toBe(false);
    expect(result.items).toEqual([
      { sphId: 'sph001', nickname: '林渔渔', revenue: 1200, duration: 8.5 },
      { sphId: 'sph002', nickname: '', revenue: 300, duration: 4 },
    ]);
  });

  it('getStreamerRangeRanking 数仓失败时返回 failed 标记而不是抛错', async () => {
    querySpy.mockRejectedValue(new Error('connect ECONNREFUSED'));

    const result = await service.getStreamerRangeRanking({
      startDate: '2026-11-01',
      endDate: '2026-11-11',
      metric: 'revenue',
      limit: 50,
    });

    expect(result).toEqual({ items: [], failed: true });
  });

  it('getWeeklyRevenueRanking 透传周区间与重试预算（不再抛 reading queryRangeRanking）', async () => {
    querySpy.mockResolvedValue([
      {
        sph_id: 'sph001',
        nick_name: '林渔渔',
        total_reward: 900,
        total_duration: 6,
      },
    ]);

    const list = await service.getWeeklyRevenueRanking(50, '2026-11-09');

    expect(list).toEqual([
      {
        sphId: 'sph001',
        nickname: '林渔渔',
        weeklyRevenue: 900,
        weeklyDuration: 6,
      },
    ]);
    const [sql, params, opts] = querySpy.mock.calls[0];
    expect(String(sql)).toContain('BETWEEN ? AND ?');
    expect(params).toEqual(['2026-11-09', '2026-11-15', 50]);
    expect(opts).toEqual({ retries: 3, timeoutMs: 15000 });
  });

  it('getOperatorNameBySphId 返回数仓责任运营（不再抛 reading getStreamerOperatorMap）', async () => {
    querySpy.mockResolvedValue([{ sph_id: 'sph001', operator_name: '管理员乙' }]);

    await expect(service.getOperatorNameBySphId('sph001')).resolves.toBe('管理员乙');
  });

  it('getLiveDuration 复用批量聚合返回时长（不再抛 reading getLiveDurationMap）', async () => {
    querySpy.mockResolvedValue([{ sph_id: 'sph001', duration_hour: 3.5 }]);

    await expect(service.getLiveDuration('sph001', '2026-11-11')).resolves.toBe(3.5);
  });
});
