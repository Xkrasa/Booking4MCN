import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';

import { fake } from '../helpers/test-doubles';
/**
 * 数仓就绪闸门（2026-09-29）。
 *
 * 背景：数仓当天数据未刷入时，原实现把「查不到时长」当成「未开播」判 breach，
 * 导致整批误判（线上：09-28 的 20 条场次 19 条被判违约）。
 * 本文件钉住两道防线：
 *  1. `isDailyLiveDataReady` 的判据（有行 + 实播主播数量级；异常一律判未就绪）；
 *  2. `check()` 在未就绪时**跳过判定、不查任何预约、不写任何 verdict**。
 */
describe('ExternalStreamerService.isDailyLiveDataReady — 数仓就绪探测', () => {
  let service: ExternalStreamerService;
  let queryWithRetry: jest.Mock;

  beforeEach(() => {
    service = new ExternalStreamerService();
    const priv = service as unknown as {
      getPool: () => unknown;
      queryWithRetry: (sql: string, params: unknown[]) => Promise<unknown>;
    };
    jest.spyOn(priv, 'getPool').mockReturnValue({});
    queryWithRetry = jest.fn();
    priv.queryWithRetry = fake(queryWithRetry);
  });

  it('有行且实播主播数达标 → 就绪', async () => {
    queryWithRetry.mockResolvedValue([{ total_rows: 23614, active_count: 1223 }]);
    await expect(service.isDailyLiveDataReady('2026-09-28')).resolves.toBe(true);
  });

  it('该日一行都没有（整批未刷入）→ 未就绪', async () => {
    queryWithRetry.mockResolvedValue([{ total_rows: 0, active_count: 0 }]);
    await expect(service.isDailyLiveDataReady('2026-09-28')).resolves.toBe(false);
  });

  it('有行但实播主播数坍塌 → 未就绪（挡「部分刷入」）', async () => {
    queryWithRetry.mockResolvedValue([{ total_rows: 23614, active_count: 12 }]);
    await expect(service.isDailyLiveDataReady('2026-09-28')).resolves.toBe(false);
  });

  it('查询异常 → 未就绪（宁可跳过本轮，也不误判违约）', async () => {
    queryWithRetry.mockRejectedValue(new Error('connect timeout'));
    await expect(service.isDailyLiveDataReady('2026-09-28')).resolves.toBe(false);
  });

  it('连接池不可用 → 未就绪', async () => {
    const priv = service as unknown as { getPool: () => unknown };
    jest.spyOn(priv, 'getPool').mockReturnValue(null);
    await expect(service.isDailyLiveDataReady('2026-09-28')).resolves.toBe(false);
  });

  it('阈值可由入参覆盖（便于按业务淡季调整）', async () => {
    queryWithRetry.mockResolvedValue([{ total_rows: 23614, active_count: 50 }]);
    await expect(service.isDailyLiveDataReady('2026-09-28', 30)).resolves.toBe(true);
    await expect(service.isDailyLiveDataReady('2026-09-28', 100)).resolves.toBe(false);
  });
});

describe('LiveAttendanceService.check — 未就绪时跳过判定', () => {
  let service: LiveAttendanceService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
    execute: jest.Mock;
  };
  let mockExternalStreamer: {
    isDailyLiveDataReady: jest.Mock;
    getLiveDurationMapStrict: jest.Mock;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-29T12:00:00+08:00'));
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      // 默认查到空列表（决策2A 后预约查询前移于闸门，未就绪用例也会走到这里）
      where: jest.fn().mockResolvedValue([]),
      limit: jest.fn().mockResolvedValue([]),
      execute: jest.fn().mockResolvedValue([]),
    };
    mockExternalStreamer = {
      isDailyLiveDataReady: jest.fn(),
      getLiveDurationMapStrict: jest.fn().mockResolvedValue(new Map()),
    };
    service = new LiveAttendanceService(
      fake(mockDb),
      fake(mockExternalStreamer),
      fake({ ensureExists: jest.fn().mockResolvedValue(undefined) }),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('当日数据未就绪 → 跳过：不写考勤、返回 skippedReason', async () => {
    mockExternalStreamer.isDailyLiveDataReady.mockResolvedValue(false);

    const res = await service.check();

    expect(res.skippedReason).toBe('data_not_ready');
    expect(res.updated).toBe(0);
    expect(res.items).toEqual([]);
    // 决策2A 后预约查询前移（闸门需要据此判断跨午夜），但绝不写 attendance_log
    expect(mockDb.execute).not.toHaveBeenCalled();
    // 探测的是「昨天」（北京时间 2026-09-28）
    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledWith('2026-09-28');
  });

  it('数据已就绪 → 正常进入判定（不再有 skippedReason）', async () => {
    mockExternalStreamer.isDailyLiveDataReady.mockResolvedValue(true);
    // check() 的预约查询是 select().from().where() 后直接 await，没有 .limit()
    mockDb.where.mockResolvedValue([]);

    const res = await service.check();

    expect(res.skippedReason).toBeUndefined();
    expect(mockDb.select).toHaveBeenCalled();
  });

  it('决策2A：当日就绪但存在跨午夜晚且次日未就绪 → 跳过（next_day_data_not_ready）', async () => {
    // 当日就绪、次日（2026-09-29）未刷入
    mockExternalStreamer.isDailyLiveDataReady.mockImplementation(
      async (date: string) => date === '2026-09-28',
    );
    // 存在跨午夜预约（22:00 → 次日 02:00）
    mockDb.where.mockResolvedValue([
      {
        id: 'b-1',
        sphId: 'SPH1',
        nickname: '主播甲',
        bookingDate: '2026-09-28',
        startHour: 22,
        endHour: 2,
      },
    ]);

    const res = await service.check();

    expect(res.skippedReason).toBe('next_day_data_not_ready');
    expect(res.updated).toBe(0);
    // 不写任何考勤——跨午夜晚在次日分区未刷入时按单日求和必然误判
    expect(mockDb.execute).not.toHaveBeenCalled();
    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledWith('2026-09-29');
  });

  it('决策2A：跨午夜晚 + 当日与次日均就绪 → 正常判定（次日探测过）', async () => {
    mockExternalStreamer.isDailyLiveDataReady.mockResolvedValue(true);
    mockDb.where.mockResolvedValue([
      {
        id: 'b-1',
        sphId: 'SPH1',
        nickname: '主播甲',
        bookingDate: '2026-09-28',
        startHour: 22,
        endHour: 2,
      },
    ]);

    const res = await service.check();

    expect(res.skippedReason).toBeUndefined();
    // 当日与次日都被探测过
    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledWith('2026-09-28');
    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledWith('2026-09-29');
  });

  it('决策2A：无跨午夜晚时不探测次日（少一次数仓查询）', async () => {
    mockExternalStreamer.isDailyLiveDataReady.mockResolvedValue(true);
    mockDb.where.mockResolvedValue([
      {
        id: 'b-2',
        sphId: 'SPH2',
        nickname: '主播乙',
        bookingDate: '2026-09-28',
        startHour: 14,
        endHour: 18,
      },
    ]);

    await service.check();

    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledTimes(1);
    expect(mockExternalStreamer.isDailyLiveDataReady).toHaveBeenCalledWith('2026-09-28');
  });
});
