import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';

type Internals = {
  getPool: () => unknown;
  queryWithRetry: (
    sql: string,
    params?: unknown[],
    opts?: { retries?: number; timeoutMs?: number },
  ) => Promise<unknown[]>;
};

describe('ExternalStreamerService — 运营→组映射缓存视图（getOperatorGroupMembersCached）', () => {
  const organizationEnvKeys = [
    'EXTERNAL_EMPLOYEE_DEPT_TABLE',
    'EXTERNAL_EMPLOYEE_DEPT_TYPES',
    'EXTERNAL_EMPLOYEE_COMPANY_NAMES',
    'EXTERNAL_EMPLOYEE_EXCLUDED_GROUPS',
  ] as const;
  const originalOrganizationEnv = Object.fromEntries(
    organizationEnvKeys.map((key) => [key, process.env[key]]),
  );
  let service: ExternalStreamerService;
  let internals: Internals;
  let querySpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of organizationEnvKeys) delete process.env[key];
    jest.useFakeTimers();
    service = new ExternalStreamerService();
    internals = service as unknown as Internals;
    jest.spyOn(internals, 'getPool').mockReturnValue({});
    querySpy = jest.spyOn(internals, 'queryWithRetry').mockResolvedValue([
      { operator_name: '运营甲', group_name: '运营甲组' },
      { operator_name: '组长甲', group_name: '组长甲组' },
    ]);
  });

  afterEach(() => {
    jest.useRealTimers();
    for (const key of organizationEnvKeys) {
      const value = originalOrganizationEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('查询成功返回 { map, available: true }', async () => {
    const result = await service.getOperatorGroupMembersCached();
    expect(result.available).toBe(true);
    expect(result.map.get('运营甲')).toBe('运营甲组');
    expect(result.map.get('组长甲')).toBe('组长甲组');
    expect(querySpy).toHaveBeenCalledTimes(1);
  });

  it('查询成功但映射为空仍算可用（空是有效结论，不是故障）', async () => {
    querySpy.mockResolvedValue([]);
    const result = await service.getOperatorGroupMembersCached();
    expect(result.available).toBe(true);
    expect(result.map.size).toBe(0);
  });

  it('10 分钟内重复调用只触发一次底层查询，过期后重新查询', async () => {
    await service.getOperatorGroupMembersCached();
    await service.getOperatorGroupMembersCached();
    expect(querySpy).toHaveBeenCalledTimes(1);

    // 9 分钟：仍在正缓存窗口内
    jest.setSystemTime(Date.now() + 9 * 60 * 1000);
    await service.getOperatorGroupMembersCached();
    expect(querySpy).toHaveBeenCalledTimes(1);

    // 越过 10 分钟：缓存过期，重新查询并回填
    jest.setSystemTime(Date.now() + 10 * 60 * 1000);
    const refreshed = await service.getOperatorGroupMembersCached();
    expect(querySpy).toHaveBeenCalledTimes(2);
    expect(refreshed.available).toBe(true);
  });

  it('未配置连接返回 { map: 空, available: false }', async () => {
    jest.spyOn(internals, 'getPool').mockReturnValue(null);
    const result = await service.getOperatorGroupMembersCached();
    expect(result.available).toBe(false);
    expect(result.map.size).toBe(0);
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('底层查询失败返回 { map: 空, available: false }', async () => {
    querySpy.mockRejectedValue(new Error('数仓连接失败'));
    const result = await service.getOperatorGroupMembersCached();
    expect(result.available).toBe(false);
    expect(result.map.size).toBe(0);
    expect(querySpy).toHaveBeenCalledTimes(1);
  });

  it('失败后 60 秒内不重试（负缓存），过期后恢复重试', async () => {
    querySpy.mockRejectedValue(new Error('数仓连接失败'));
    const first = await service.getOperatorGroupMembersCached();
    expect(first.available).toBe(false);

    // 30 秒：负缓存仍有效，不打底层查询
    jest.setSystemTime(Date.now() + 30 * 1000);
    const second = await service.getOperatorGroupMembersCached();
    expect(second.available).toBe(false);
    expect(querySpy).toHaveBeenCalledTimes(1);

    // 61 秒后：负缓存过期，数仓恢复 → 重试成功并转正缓存
    querySpy.mockResolvedValue([
      { operator_name: '运营甲', group_name: '运营甲组' },
    ]);
    jest.setSystemTime(Date.now() + 61 * 1000);
    const third = await service.getOperatorGroupMembersCached();
    expect(querySpy).toHaveBeenCalledTimes(2);
    expect(third.available).toBe(true);
    expect(third.map.get('运营甲')).toBe('运营甲组');

    // 自愈后再次调用命中新正缓存，不再触发查询
    await service.getOperatorGroupMembersCached();
    expect(querySpy).toHaveBeenCalledTimes(2);
  });

  it('底层 SQL 联合主播明细表与中性默认员工维表，不附带内部组织筛选', async () => {
    await service.getOperatorGroupMembersCached();
    const [sql] = querySpy.mock.calls[0];
    expect(String(sql)).toContain('live_daily_stats');
    expect(String(sql)).toContain('employee_department');
    expect(String(sql)).toContain('UNION ALL');
    expect(String(sql)).not.toContain('belong_dept_type');
    expect(String(sql)).not.toContain('company_department_name');
  });

  it('组织筛选使用环境配置与查询参数，不拼接配置值', async () => {
    process.env.EXTERNAL_EMPLOYEE_DEPT_TABLE = 'warehouse_employee_directory';
    process.env.EXTERNAL_EMPLOYEE_DEPT_TYPES = '线上运营,线下运营';
    process.env.EXTERNAL_EMPLOYEE_COMPANY_NAMES = '示例公司';
    process.env.EXTERNAL_EMPLOYEE_EXCLUDED_GROUPS = '未分组';

    await service.getOperatorGroupMembersCached();

    const [sql, params] = querySpy.mock.calls[0];
    expect(String(sql)).toContain('warehouse_employee_directory');
    expect(String(sql)).toContain('`belong_dept_type` IN (?,?)');
    expect(String(sql)).toContain('`company_department_name` IN (?)');
    expect(String(sql)).toContain("`group_department_name` NOT IN (?)");
    expect(String(sql)).not.toContain('示例公司');
    expect(String(sql)).not.toContain('未分组');
    expect(params).toEqual([
      expect.any(String),
      '线上运营',
      '线下运营',
      '线上运营',
      '线下运营',
      '示例公司',
      '未分组',
    ]);
  });

  describe('既有公开方法 getOperatorGroupMembers — 签名与行为不变', () => {
    it('成功返回 Map 本体（不带 available 包装）', async () => {
      const map = await service.getOperatorGroupMembers();
      expect(map).toBeInstanceOf(Map);
      expect(map.get('运营甲')).toBe('运营甲组');
      expect(map.get('组长甲')).toBe('组长甲组');
    });

    it('未配置连接 / 查询失败返回空 Map', async () => {
      jest.spyOn(internals, 'getPool').mockReturnValue(null);
      const unconfigured = await service.getOperatorGroupMembers();
      expect(unconfigured.size).toBe(0);

      querySpy.mockRejectedValue(new Error('数仓连接失败'));
      const failed = await service.getOperatorGroupMembers();
      expect(failed.size).toBe(0);
    });

    it('不走缓存视图：每次调用都触发底层查询（缓存视图有热数据也一样）', async () => {
      // 先把缓存视图喂热
      await service.getOperatorGroupMembersCached();
      expect(querySpy).toHaveBeenCalledTimes(1);
      // 既有方法不读缓存视图，行为与重构前一致：每次真实查询
      await service.getOperatorGroupMembers();
      await service.getOperatorGroupMembers();
      expect(querySpy).toHaveBeenCalledTimes(3);
    });
  });
});
