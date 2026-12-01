import { Logger } from '@nestjs/common';
import {
  WarehouseGateway,
  escapeLikeKeyword,
  readWarehouseConfig,
} from '@server/modules/external-streamer/warehouse-gateway';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';

type ServiceInternals = {
  getPool: () => unknown;
  queryWithRetry: (
    sql: string,
    params?: unknown[],
    opts?: { retries?: number; timeoutMs?: number },
  ) => Promise<unknown[]>;
  operatorGroupCache: Map<string, { value: string; expireAt: number }>;
};

describe('WarehouseGateway & ExternalStreamerService Wave 5 invariants', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('WarehouseGateway.queryWithRetry fails fast on unconfigured pool without burning retries', async () => {
    const gateway = new WarehouseGateway(new Logger('TestGateway'));
    const getPoolSpy = jest.spyOn(gateway, 'getPool').mockReturnValue(null);
    const start = Date.now();

    await expect(
      gateway.queryWithRetry('SELECT 1', [], { retries: 3, timeoutMs: 5000 }),
    ).rejects.toThrow('外部数据源未配置');

    // 未配置连接池必须在重试循环前立刻返回，只调用一次 getPool 且不经历 1.4s 退避
    expect(getPoolSpy).toHaveBeenCalledTimes(1);
    expect(Date.now() - start).toBeLessThan(150);
  });

  it('escapeLikeKeyword escapes backslash, percent, and underscore', () => {
    expect(escapeLikeKeyword('a_b%c\\d')).toBe('a\\_b\\%c\\\\d');
  });

  it('默认员工维表使用中性名称，组织筛选默认留空且可由环境变量配置', () => {
    const keys = [
      'EXTERNAL_EMPLOYEE_DEPT_TABLE',
      'EXTERNAL_EMPLOYEE_DEPT_TYPES',
      'EXTERNAL_EMPLOYEE_COMPANY_NAMES',
      'EXTERNAL_EMPLOYEE_EXCLUDED_GROUPS',
    ] as const;
    const previous = Object.fromEntries(
      keys.map((key) => [key, process.env[key]]),
    );
    for (const key of keys) delete process.env[key];

    try {
      const defaults = readWarehouseConfig();
      expect(defaults.employeeDeptTable).toBe('employee_department');
      expect(defaults.employeeDeptTypeValues).toEqual([]);
      expect(defaults.employeeCompanyNames).toEqual([]);
      expect(defaults.employeeExcludedGroupNames).toEqual([]);

      process.env.EXTERNAL_EMPLOYEE_DEPT_TYPES = ' 线上运营, 线下运营 ';
      process.env.EXTERNAL_EMPLOYEE_COMPANY_NAMES = '示例公司';
      process.env.EXTERNAL_EMPLOYEE_EXCLUDED_GROUPS = '未分组';
      const configured = readWarehouseConfig();
      expect(configured.employeeDeptTypeValues).toEqual(['线上运营', '线下运营']);
      expect(configured.employeeCompanyNames).toEqual(['示例公司']);
      expect(configured.employeeExcludedGroupNames).toEqual(['未分组']);
    } finally {
      for (const key of keys) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('缺少外部数仓主机时保持未配置，不创建连接池', () => {
    const previousHost = process.env.EXTERNAL_MYSQL_HOST;
    delete process.env.EXTERNAL_MYSQL_HOST;
    try {
      const gateway = new WarehouseGateway(new Logger('UnconfiguredGateway'));
      expect(gateway.configured).toBe(false);
      expect(gateway.getPool()).toBeNull();
    } finally {
      if (previousHost === undefined) delete process.env.EXTERNAL_MYSQL_HOST;
      else process.env.EXTERNAL_MYSQL_HOST = previousHost;
    }
  });

  it('Decision 1A: getRevenueDurationRangeMap reports degraded=true when unconfigured for non-empty inputs, false for empty inputs', async () => {
    const service = new ExternalStreamerService();
    const internals = service as unknown as ServiceInternals;
    jest.spyOn(internals, 'getPool').mockReturnValue(null);

    const nonEmpty = await service.getRevenueDurationRangeMap(
      ['sph-1'],
      ['2026-11-25'],
    );
    expect(nonEmpty.degraded).toBe(true);
    expect(nonEmpty.map.size).toBe(0);

    const empty = await service.getRevenueDurationRangeMap([], ['2026-11-25']);
    expect(empty.degraded).toBe(false);
    expect(empty.map.size).toBe(0);
  });

  it('Decision 1A: getLiveScoreMap stays silent empty Map when warehouse is unconfigured', async () => {
    const service = new ExternalStreamerService();
    const internals = service as unknown as ServiceInternals;
    jest.spyOn(internals, 'getPool').mockReturnValue(null);

    const scores = await service.getLiveScoreMap(['sph-1']);
    expect(scores.size).toBe(0);
  });

  it('getOperatorGroupMap sweeps expired entries across day boundaries to prevent unbounded cache growth', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-25T10:00:00+08:00'));

    const service = new ExternalStreamerService();
    const internals = service as unknown as ServiceInternals;
    jest.spyOn(internals, 'getPool').mockReturnValue({});
    jest
      .spyOn(internals, 'queryWithRetry')
      .mockResolvedValueOnce([{ sph_id: 'sph-old', group_name: '一组' }])
      .mockResolvedValueOnce([{ sph_id: 'sph-new', group_name: '二组' }]);

    await service.getOperatorGroupMap(['sph-old']);
    expect(internals.operatorGroupCache.has('sph-old')).toBe(true);

    // 跨日后查询另一位主播，应自动清扫已过期的 sph-old 条目
    jest.setSystemTime(new Date('2026-11-26T10:00:00+08:00'));
    const next = await service.getOperatorGroupMap(['sph-new']);
    expect(next.get('sph-new')).toBe('二组');
    expect(internals.operatorGroupCache.has('sph-old')).toBe(false);
    expect(internals.operatorGroupCache.has('sph-new')).toBe(true);
  });
});
