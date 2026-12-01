import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';

import { fake } from '../helpers/test-doubles';
const recentDate = (offsetDays: number): string =>
  new Date(Date.now() - offsetDays * 86400000).toISOString().slice(0, 10);

describe('LiveAttendanceService — 考勤修正与封禁风控业务逻辑', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-11T12:00:00+08:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  let service: LiveAttendanceService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
    execute: jest.Mock;
  };
  let mockExternalStreamer: {
    getLiveDurationMap: jest.Mock;
  };
  let mockStreamerScoreService: {
    ensureExists: jest.Mock;
  };

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([
        { id: 'b-123', sphId: 'sph123', nickname: '国舞洛洛059' },
      ]),
      execute: jest.fn().mockResolvedValue([]),
    };
    mockExternalStreamer = {
      getLiveDurationMap: jest.fn().mockResolvedValue(new Map([['sph123', 4.5]])),
    };
    mockStreamerScoreService = {
      ensureExists: jest.fn().mockResolvedValue(undefined),
    };

    service = new LiveAttendanceService(
      fake(mockDb),
      fake(mockExternalStreamer),
      fake(mockStreamerScoreService),
    );
  });

  it('updateAttendance: 将违约状态修正为 on_time 并校正考勤积分', async () => {
    // 模拟旧考勤状态为 breach
    mockDb.execute.mockResolvedValueOnce([{ verdict: 'breach' }]);

    const res = await service.updateAttendance(
      'b-123',
      { verdict: 'on_time' },
      '管理员张三',
    );

    expect(res.success).toBe(true);
    expect(res.verdict).toBe('on_time');
    expect(mockStreamerScoreService.ensureExists).toHaveBeenCalledWith('sph123', '国舞洛洛059');
  });

  it('getBannedStreamers: 聚合当月累计折算违约分 ≥ 2 的主播并输出恢复时间', async () => {
    // 固定基准日下 d1/d2 必在同一个自然月内，无需跨月退化分支
    const d2 = recentDate(2);
    const d1 = recentDate(4);
    // 模拟 liveStats 包含 2 次违约（折算 2 分）
    mockDb.execute.mockResolvedValueOnce([
      {
        sph_id: 'sph_demo_004',
        nickname: '主播庚',
        operator_name: '钱二',
        verdict: 'breach',
        breach_date: d1,
      },
      {
        sph_id: 'sph_demo_004',
        nickname: '主播庚',
        operator_name: '钱二',
        verdict: 'breach',
        breach_date: d2,
      },
    ]);
    // 模拟 exemptRows
    mockDb.execute.mockResolvedValueOnce([]);
    // 模拟 makeup_streamer_ban（手动封禁）
    mockDb.execute.mockResolvedValueOnce([]);

    const res = await service.getBannedStreamers();
    expect(res.items.length).toBeGreaterThanOrEqual(1);
    const wanli = res.items.find((i) => i.nickname === '主播庚');
    expect(wanli).toBeDefined();
    expect(wanli?.banType).toBe('monthly_auto');
    expect(wanli?.banScore).toBe(2);
  });

  it('unbanMonthly: 一键解除当月自动熔断', async () => {
    const d2 = recentDate(2);
    const d1 = d2.slice(8) >= '03' ? recentDate(4) : d2;
    // 模拟 getBannedStreamers 内部的 3 次查询 + 解除写豁免
    mockDb.execute.mockResolvedValueOnce([
      {
        sph_id: 'sph_demo_004',
        nickname: '主播庚',
        operator_name: '钱二',
        verdict: 'breach',
        breach_date: d1,
      },
      {
        sph_id: 'sph_demo_004',
        nickname: '主播庚',
        operator_name: '钱二',
        verdict: 'breach',
        breach_date: d2,
      },
    ]);
    mockDb.execute.mockResolvedValueOnce([]); // exemptRows
    mockDb.execute.mockResolvedValueOnce([]); // permanentBans
    mockDb.execute.mockResolvedValueOnce([]); // ban_lift_record insert

    const res = await service.unbanMonthly('sph_demo_004', '主播庚', d2.slice(0, 7), '管理员张三');
    expect(res.success).toBe(true);
    expect(mockDb.execute).toHaveBeenCalled();
  });

  it('manualBan & unbanManual: 手动封禁与解除', async () => {
    const res1 = await service.manualBan('sph123', '测试主播', '管理员封禁', '管理员张三');
    expect(res1.success).toBe(true);

    const res2 = await service.unbanManual('ban-1');
    expect(res2.success).toBe(true);
  });
});
